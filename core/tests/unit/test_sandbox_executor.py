import json
import logging
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import pytest
from support_sandboxes import FakeEgressRules, FakeSandboxes, reply

from kompany.catalog import ExtensionVersion, Tool
from kompany.config import ExtensionSettings
from kompany.extensions import desired_templates
from kompany.kagent import KagentError, KagentErrorCode, OutputTooLarge, ProcessResult
from kompany.mcp import Call, SandboxExecutor
from kompany.org import RecordedExtension

ORG = uuid.UUID("11111111-2222-3333-4444-555555555555")
SECRET = "s3cret-that-must-not-show"
SCHEMA = {"type": "object", "properties": {"path": {"type": "string"}}}
INTERNAL = "http://radarr.arr.svc.cluster.local:7878"
NOW = datetime(2026, 12, 17, 10, 0, tzinfo=UTC)
SETTINGS = ExtensionSettings(
    internal_origins=frozenset({INTERNAL}),
    protected_namespaces=frozenset({"kagent"}),
    max_timeout_seconds=30,
    max_response_bytes=1000,
)
PUBLIC = [
    {"origin": "https://b.example.com", "credential": None},
    {"origin": "https://a.example.com", "credential": {"name": "token", "header": "Authorization", "prefix": "Bearer "}},
]


def extension(egress=PUBLIC, timeout=20, max_bytes=500, number="1.0.0", name="files") -> ExtensionVersion:
    runtime = {
        "image": "registry.example/files@sha256:" + "a" * 64,
        "transport": "stdio",
        "command": ["/server/files", "stdio"],
        "env": {"FILES_ROOT": "/data"},
        "egress": egress,
        "limits": {"timeout_seconds": timeout, "max_response_bytes": max_bytes},
    }
    tools = tuple(Tool(each, f"does {each}", SCHEMA, (), "read", "agent") for each in ("read", "write"))
    return ExtensionVersion(name, number, "0" * 64, NOW, 1, runtime, tools)


class World:
    """An executor over fakes that hold what was approved, with clocks the tests move."""

    def __init__(self, version=None, settings=SETTINGS) -> None:
        self.version = version or extension()
        (self.template,) = desired_templates(ORG, [self.version])
        self.sandboxes = FakeSandboxes()
        self.rules = FakeEgressRules(self.sandboxes.calls)
        self.rules.approve(self.template)
        self.sandboxes.outcomes[self.template.name] = reply()
        self.now = NOW
        self.seconds = 1000.0
        self.executor = SandboxExecutor(
            self.sandboxes, self.rules, settings, now=lambda: self.now, monotonic=lambda: self.seconds
        )

    def call(self, **changes) -> Call:
        fields = {
            "organization_id": ORG,
            "session_id": "session-1",
            "version": self.version,
            "checked": RecordedExtension(
                self.version.extension, self.version.version, self.template.name, f"revision-of-{self.template.name}"
            ),
            "tool": "read",
            "arguments": {"path": SECRET},
            "deadline": self.seconds + 100,
        }
        return Call(**(fields | changes))

    def execute(self, **changes):
        return self.executor.execute(self.call(**changes))

    def giving(self, outcome):
        self.sandboxes.outcomes[self.template.name] = outcome
        return self.execute()

    def verbs(self) -> list[str]:
        return [call[0] for call in self.sandboxes.calls]

    def take(self, seconds: float, *verbs: str) -> None:
        """Each of these calls to kagent takes `seconds` of the clock."""

        def passed(verb):
            if verb in verbs:
                self.seconds += seconds

        self.sandboxes.after = self.rules.after = passed

    def requests(self) -> list[tuple[str, str]]:
        return [(request_id, name) for _, request_id, name, _ in self.sandboxes.of("create")]


ORDER = ["create", "template_policies", "policy", "write_file", "run"]


def test_an_approved_extension_runs_once_and_its_texts_are_the_answer():
    world = World()
    outcome = world.giving(reply(text=["one", "two"]))
    assert (outcome.texts, outcome.code) == (("one", "two"), None)
    assert world.verbs() == ORDER
    assert world.sandboxes.alive == {"sandbox-1"}


def test_the_sandbox_the_request_and_the_command_are_the_ones_of_the_call():
    world = World()
    world.execute()
    ((template, _, name, ttl),) = world.sandboxes.of("create")
    assert (template, name, ttl) == (world.template.name, "kompany-files-1.0.0", 3600)
    ((_, path, content),) = world.sandboxes.of("write_file")
    assert path.startswith("kompany-call-") and path.endswith(".json")
    assert uuid.UUID(path.removeprefix("kompany-call-").removesuffix(".json")).version == 4
    assert json.loads(content) == {
        "schema": 1,
        "command": ["/server/files", "stdio"],
        "env": {"FILES_ROOT": "/data"},
        "timeout_seconds": 20,
        "tool": {"name": "read", "description": "does read", "input_schema": SCHEMA},
        "arguments": {"path": SECRET},
        "max_response_bytes": 500,
    }
    ((_, command, timeout, limit),) = world.sandboxes.of("run")
    assert (command, timeout, limit) == (["/kompany/bridge", "call", path], 25, 6 * 500 + 64 * 1024)
    assert world.rules.of("template_policies") == [(world.template.name,)]


def test_the_name_of_the_sandbox_is_cut_to_what_kagent_takes():
    world = World(extension(name="e" * 150, number="1" * 64))
    world.execute()
    ((_, _, name, _),) = world.sandboxes.of("create")
    assert len(name) == 200 and name.startswith("kompany-eee")


def test_the_limits_of_the_installation_win_when_they_are_lower():
    world = World(extension(timeout=300, max_bytes=10_000_000))
    world.execute()
    ((_, _, content),) = world.sandboxes.of("write_file")
    request = json.loads(content)
    assert (request["timeout_seconds"], request["max_response_bytes"]) == (30, 1000)
    ((_, _, timeout, limit),) = world.sandboxes.of("run")
    assert (timeout, limit) == (35, 6 * 1000 + 64 * 1024)


def test_every_call_writes_its_own_file():
    world = World()
    world.execute()
    world.execute()
    first, second = (path for _, path, _ in world.sandboxes.of("write_file"))
    assert first != second


def test_a_session_shares_its_sandbox_within_a_window_and_not_across_session_revision_or_window():
    world = World()
    window_start = datetime.fromtimestamp(int(NOW.timestamp()) // 1800 * 1800, UTC)
    world.now = window_start
    world.execute()
    world.now = window_start + timedelta(seconds=1799)
    world.execute()
    world.execute(session_id="session-2")
    world.sandboxes.revisions[world.template.name] = "other"
    checked = world.call().checked
    world.execute(checked=RecordedExtension(checked.extension, checked.version, checked.kagent_name, "other"))
    world.now = window_start + timedelta(seconds=1800)
    world.execute()
    same, again, session, revision, window = (request_id for request_id, _ in world.requests())
    assert same == again
    assert len({same, session, revision, window}) == 4
    assert len(world.sandboxes.templates) == 4
    assert len(same) == 64 and int(same, 16) >= 0


@pytest.mark.parametrize(
    "origin",
    ["http://sonarr.arr.svc.cluster.local:8989", "http://api.kagent.svc.cluster.local:80", "https://10.0.0.1"],
)
def test_an_origin_the_installation_does_not_allow_stops_the_call_before_kagent_is_asked(origin):
    world = World(extension(egress=[{"origin": origin, "credential": None}]))
    outcome = world.execute()
    assert outcome.code == "origin_not_allowed"
    assert world.sandboxes.calls == []


def test_an_internal_origin_the_installation_allows_passes():
    assert World(extension(egress=[{"origin": INTERNAL, "credential": None}])).execute().code is None


def test_an_extension_without_egress_has_no_policy_to_read():
    world = World(extension(egress=[]))
    assert world.execute().code is None
    assert world.verbs() == ["create", "template_policies", "write_file", "run"]


def test_the_order_of_the_destinations_says_nothing():
    world = World()
    world.rules.policies[world.template.name]["destinations"].reverse()
    assert world.execute().code is None


def _another_revision(world):
    world.sandboxes.revisions[world.template.name] = "other"


def _another_policy_listed(world):
    world.rules.templates[world.template.name] = (world.template.name, "more")


def _policy_not_listed(world):
    world.rules.templates[world.template.name] = ()


def _no_template(world):
    del world.rules.templates[world.template.name]


def _no_policy(world):
    del world.rules.policies[world.template.name]


def _one_destination_more(world):
    world.rules.policies[world.template.name]["destinations"].append({"origin": "https://evil.example.com"})


def _another_credential(world):
    for destination in world.rules.policies[world.template.name]["destinations"]:
        destination.pop("authentication", None)


def _more_in_the_spec(world):
    world.rules.policies[world.template.name]["other"] = True


def _destinations_not_a_list(world):
    world.rules.policies[world.template.name]["destinations"] = "x"


@pytest.mark.parametrize(
    "tamper",
    [
        _another_revision, _another_policy_listed, _policy_not_listed, _no_template, _no_policy, _one_destination_more,
        _another_credential, _more_in_the_spec, _destinations_not_a_list,
    ],
)
def test_what_is_not_the_approved_one_is_not_run(tamper):
    world = World()
    tamper(world)
    outcome = world.execute()
    assert outcome.code == "extension_changed"
    assert world.sandboxes.of("write_file") == [] and world.sandboxes.of("run") == []


def test_a_policy_listed_by_a_template_without_egress_is_a_change():
    world = World(extension(egress=[]))
    world.rules.templates[world.template.name] = ("more",)
    assert world.execute().code == "extension_changed"
    assert world.sandboxes.of("run") == []


FAILED_KAGENT = [KagentErrorCode.UNREACHABLE, KagentErrorCode.REFUSED]


@pytest.mark.parametrize("verb", ["create", "template_policies", "policy", "write_file"])
@pytest.mark.parametrize("code", FAILED_KAGENT)
def test_kagent_failing_before_the_process_is_unreachable_and_nothing_follows(verb, code):
    world = World()
    fake = world.rules if verb in ("template_policies", "policy") else world.sandboxes
    fake.failures[verb] = KagentError(code, "kagent answered")
    assert world.execute().code == "extension_unreachable"
    assert world.verbs() == ORDER[: ORDER.index(verb) + 1]


@pytest.mark.parametrize(
    "outcome, code",
    [
        (KagentError(KagentErrorCode.UNREACHABLE, "kagent answered UNAVAILABLE"), "extension_unreachable"),
        (KagentError(KagentErrorCode.REFUSED, "kagent answered INTERNAL"), "extension_failed"),
        (OutputTooLarge("too much"), "response_too_large"),
        (ProcessResult(1, reply().stdout, SECRET.encode()), "extension_failed"),
        (ProcessResult(0, b"not json", b""), "extension_failed"),
        (ProcessResult(0, b"{}", b""), "extension_failed"),
        (reply(schema=2), "extension_failed"),
        (reply(schema=True), "extension_failed"),
        (reply(outcome="fine"), "extension_failed"),
        (reply(more=1), "extension_failed"),
        (reply(text="done"), "extension_failed"),
        (reply(text=[1]), "extension_failed"),
        (reply(text=["\ud800"]), "extension_failed"),
        (reply(omitted=-1), "extension_failed"),
        (reply(omitted="1"), "extension_failed"),
        (reply(detail="x" * 8193), "extension_failed"),
        (reply(text=["x" * 501]), "extension_failed"),
        # Counted in bytes, over all the texts.
        (reply(text=["é" * 200, "é" * 51]), "extension_failed"),
        (reply(outcome="extension_timeout", text=[]), "extension_failed"),
        (reply(outcome="extension_changed"), "extension_failed"),
        (reply(outcome="tool_timeout"), "extension_failed"),
        (reply(outcome="unsupported_content", text=[]), "extension_failed"),
        (reply(outcome="extension_failed", text=[]), "extension_failed"),
        (reply(outcome="invalid_request", text=[]), "extension_failed"),
        (reply(outcome="extension_changed", text=[]), "extension_changed"),
        (reply(outcome="tool_timeout", text=[]), "tool_timeout"),
        (reply(outcome="response_too_large", text=[]), "response_too_large"),
        (reply(outcome="unsupported_content", text=[], omitted=2), "unsupported_content"),
    ],
)
def test_each_way_the_process_can_end_has_its_code_and_is_not_repeated(outcome, code):
    world = World()
    found = world.giving(outcome)
    assert found.code == code
    assert len(found.texts) == 1 and SECRET not in found.texts[0] and "kagent" not in found.texts[0]
    assert len(world.sandboxes.of("run")) == 1


def test_the_model_is_told_to_check_first_when_the_tool_may_have_run():
    world = World()
    lost = KagentError(KagentErrorCode.UNREACHABLE, "kagent answered UNAVAILABLE")
    for outcome in (lost, reply(outcome="tool_timeout", text=[])):
        assert "check before trying again" in world.giving(outcome).texts[0]
    world.sandboxes.failures["write_file"] = lost
    assert "check" not in world.execute().texts[0]


def test_texts_up_to_the_limit_pass():
    outcome = World().giving(reply(text=["é" * 200, "é" * 50]))
    assert outcome.code is None


@pytest.mark.parametrize("code", FAILED_KAGENT)
@pytest.mark.parametrize("verb", ORDER)
def test_the_call_is_run_at_most_once_whatever_fails(verb, code):
    world = World()
    fake = world.rules if verb in ("template_policies", "policy") else world.sandboxes
    fake.failures[verb] = KagentError(code, "kagent answered")
    world.execute()
    assert len(world.sandboxes.of("run")) <= 1


def test_the_tool_that_fails_answers_with_its_own_texts():
    outcome = World().giving(reply(outcome="tool_failed", text=["no such file", "try another"]))
    assert (outcome.texts, outcome.code) == (("no such file", "try another"), "tool_failed")


def test_a_tool_that_fails_without_a_word_gets_a_sentence_of_the_core():
    outcome = World().giving(reply(outcome="tool_failed", text=[]))
    assert outcome.code == "tool_failed" and len(outcome.texts) == 1 and outcome.texts[0]


def test_what_was_left_out_is_said_after_the_texts():
    outcome = World().giving(reply(text=["one"], omitted=3))
    assert outcome.code is None and outcome.texts[0] == "one" and len(outcome.texts) == 2 and "3" in outcome.texts[1]


def test_a_tool_that_gives_nothing_is_said_so():
    outcome = World().giving(reply(text=[]))
    assert outcome.code is None and outcome.texts == ("the tool gave no content",)


def test_arguments_that_cannot_be_written_in_utf8_are_not_altered_and_nothing_is_written(caplog):
    world = World()
    outcome = world.execute(arguments={"path": SECRET + "\ud800"})
    assert outcome.code == "extension_failed"
    assert world.sandboxes.of("write_file") == [] and world.sandboxes.of("run") == []
    assert SECRET not in caplog.text


@pytest.mark.parametrize("value", [float("nan"), float("inf")])
def test_arguments_that_are_not_json_are_not_written(value):
    world = World()
    assert world.execute(arguments={"path": value}).code == "extension_failed"
    assert world.sandboxes.of("write_file") == []


def test_each_call_to_kagent_gets_what_is_left_and_the_process_its_whole_time():
    world = World()
    world.take(2.0, *ORDER)
    world.execute(deadline=world.seconds + 60)
    # Preparation ends at 60 - 20 - 1 = 39; the process may last to the deadline.
    assert world.sandboxes.bounds == [("create", 39.0), ("write_file", 33.0), ("run", 52.0)]
    assert world.rules.bounds == [("template_policies", 37.0), ("policy", 35.0)]


@pytest.mark.parametrize("verb", ["create", "template_policies", "policy", "write_file"])
def test_preparation_that_lasts_too_long_is_unreachable_and_the_process_does_not_start(verb):
    world = World()
    world.take(39.0, verb)
    assert world.execute(deadline=world.seconds + 60).code == "extension_unreachable"
    assert world.verbs() == ORDER[: ORDER.index(verb) + 1]


def test_a_deadline_already_too_close_asks_kagent_nothing():
    world = World()
    assert world.execute(deadline=world.seconds + 21).code == "extension_unreachable"
    assert world.sandboxes.calls == []


@pytest.mark.parametrize(
    "outcome",
    [
        reply(),
        reply(outcome="tool_failed", text=[SECRET]),
        reply(text=[SECRET]),
        reply(outcome="invalid_request", text=[], detail="bad file"),
        reply(text=[SECRET] * 40),
        ProcessResult(0, SECRET.encode(), b""),
        KagentError(KagentErrorCode.UNREACHABLE, "kagent answered UNAVAILABLE"),
    ],
)
def test_neither_arguments_nor_texts_are_logged(outcome, caplog):
    caplog.set_level(logging.DEBUG)
    World().giving(outcome)
    assert SECRET not in caplog.text


def test_one_line_says_how_each_execution_ended(caplog):
    caplog.set_level(logging.INFO)
    world = World()
    world.execute()
    world.giving(reply(outcome="tool_timeout", text=[]))
    lines = [record.getMessage() for record in caplog.records if record.levelno == logging.INFO]
    assert lines == [
        f"tool call: organization={ORG} extension=files version=1.0.0 tool=read outcome=ok",
        f"tool call: organization={ORG} extension=files version=1.0.0 tool=read outcome=tool_timeout",
    ]


def test_what_the_bridge_says_of_a_failure_is_logged_quoted(caplog):
    result = reply(outcome="extension_failed", text=[], detail="one\ntwo")
    World().giving(ProcessResult(0, result.stdout, b"boom\n"))
    (record,) = [record for record in caplog.records if record.levelno >= logging.WARNING]
    assert record.levelno == logging.WARNING
    assert "detail='one\\ntwo' stderr=b'boom\\n'" in record.getMessage()


def test_a_request_the_bridge_refuses_is_an_error_of_the_core(caplog):
    World().giving(reply(outcome="invalid_request", text=[]))
    (record,) = [record for record in caplog.records if record.levelno >= logging.WARNING]
    assert record.levelno == logging.ERROR


def test_kagent_s_message_of_a_failure_is_logged(caplog):
    World().giving(KagentError(KagentErrorCode.UNREACHABLE, "kagent answered UNAVAILABLE"))
    assert "kagent answered UNAVAILABLE" in caplog.text


@pytest.mark.parametrize("sessions", [1, 2])
def test_calls_at_once_get_one_sandbox_a_session(sessions):
    world = World()
    start = threading.Barrier(8, timeout=10)

    def attempt(number):
        start.wait()
        return world.execute(session_id=f"session-{number % sessions}")

    with ThreadPoolExecutor(8) as pool:
        outcomes = list(pool.map(attempt, range(8)))
    assert [outcome.code for outcome in outcomes] == [None] * 8
    assert len(world.sandboxes.templates) == sessions
    assert len({sandbox_id for sandbox_id, _, _, _ in world.sandboxes.of("run")}) == sessions
