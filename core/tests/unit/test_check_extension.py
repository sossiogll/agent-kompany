import json
import logging
import uuid

import pytest
from support_sandboxes import FakeSandboxes, answer

from kompany.catalog import ExtensionVersion, Tool
from kompany.kagent import KagentError, KagentErrorCode, OutputTooLarge, ProcessResult, TemplateSpec
from kompany.runs.check import check_extension
from kompany.runs.rejection import Rejection

TEMPLATE = "ka-0123456789abcdef0123"
SECRET = "s3cret-from-the-sandbox"
SCHEMA = {"type": "object", "properties": {"path": {"type": "string", "description": "perché"}}}


def version(tools=("read", "write"), extension="files", number="1.0.0", timeout=20) -> ExtensionVersion:
    runtime = {
        "command": ["/server/files", "stdio"],
        "env": {"FILES_ROOT": "/data"},
        "limits": {"timeout_seconds": timeout, "max_response_bytes": 1000},
    }
    found = tuple(Tool(name, f"does {name}", SCHEMA, (), "read", "agent") for name in tools)
    return ExtensionVersion(extension, number, "0" * 64, None, 1, runtime, found)


def template() -> TemplateSpec:
    return TemplateSpec(TEMPLATE, {}, {}, "image", {}, (), "secret")


def check(sandboxes, found=None) -> str:
    return check_extension(sandboxes, template(), found or version())


def rejected(sandboxes, found=None) -> Rejection:
    with pytest.raises(Rejection) as raised:
        check(sandboxes, found)
    assert sandboxes.alive == set() and len(sandboxes.templates) == 1
    return raised.value


def giving(outcome) -> FakeSandboxes:
    sandboxes = FakeSandboxes()
    sandboxes.outcomes[TEMPLATE] = outcome
    return sandboxes


def test_a_check_that_passes_gives_the_revision_of_the_sandbox_and_deletes_it():
    sandboxes = FakeSandboxes()
    assert check(sandboxes) == f"revision-of-{TEMPLATE}"
    assert [call[0] for call in sandboxes.calls] == ["create", "write_file", "run", "delete"]
    assert sandboxes.alive == set()


def test_the_sandbox_the_request_and_the_command_are_the_ones_of_the_version():
    sandboxes = FakeSandboxes()
    check(sandboxes)
    ((name, request_id, sandbox_name, ttl),) = sandboxes.of("create")
    assert (name, sandbox_name, ttl) == (TEMPLATE, "kompany-check-files-1.0.0", 320)
    assert uuid.UUID(request_id).version == 4
    ((_, path, content),) = sandboxes.of("write_file")
    assert path == "kompany-check.json"
    request = json.loads(content)
    assert request == {
        "schema": 1,
        "command": ["/server/files", "stdio"],
        "env": {"FILES_ROOT": "/data"},
        "timeout_seconds": 20,
        "tools": [
            {"name": "read", "description": "does read", "input_schema": SCHEMA},
            {"name": "write", "description": "does write", "input_schema": SCHEMA},
        ],
    }
    # Compact, and in UTF-8 as it is written rather than escaped.
    assert b'"schema":1,' in content and "perché".encode() in content
    ((_, command, timeout, limit),) = sandboxes.of("run")
    assert (command, timeout, limit) == (["/kompany/bridge", "check", "kompany-check.json"], 25, 256 * 1024)


def test_each_check_asks_for_a_new_sandbox():
    sandboxes = FakeSandboxes()
    check(sandboxes)
    check(sandboxes)
    first, second = (call[1] for call in sandboxes.of("create"))
    assert first != second


def test_the_name_of_the_sandbox_is_cut_to_what_kagent_takes():
    sandboxes = FakeSandboxes()
    check(sandboxes, version(extension="e" * 150, number="1" * 64))
    ((_, _, name, _),) = sandboxes.of("create")
    assert len(name) == 200 and name.startswith("kompany-check-eee")


def test_changed_tools_reject_and_are_named():
    outcome = answer(outcome="extension_changed", missing=["read"], different=["write"], detail=SECRET)
    rejection = rejected(giving(outcome))
    assert rejection.code == "extension_changed"
    assert str(rejection) == "files 1.0.0: the server's tools are not the approved ones; missing: read; different: write"


def test_only_ten_tools_of_each_kind_are_named_and_the_rest_counted():
    names = [f"t{number:02}" for number in range(25)]
    outcome = answer(outcome="extension_changed", missing=names[:10], different=names[10:])
    message = str(rejected(giving(outcome), version(names)))
    assert message.endswith(f"missing: {', '.join(names[:10])}; different: {', '.join(names[10:20])} and 5 more")


def test_a_server_that_takes_too_long_rejects_naming_the_limit():
    rejection = rejected(giving(answer(outcome="extension_timeout", detail=SECRET)))
    assert rejection.code == "extension_timeout"
    assert str(rejection) == "files 1.0.0: the server did not list its tools within 20 seconds"


@pytest.mark.parametrize(
    "outcome",
    [
        answer(outcome="extension_failed", detail=SECRET),
        answer(outcome="invalid_request", detail=SECRET),
        ProcessResult(1, answer().stdout, SECRET.encode()),
        ProcessResult(137, b"", SECRET.encode()),
        ProcessResult(0, SECRET.encode(), b""),
        ProcessResult(0, b"\xff", b""),
        ProcessResult(0, b"[]", b""),
        ProcessResult(0, b'{"schema": 1, "outcome": "ok"}', b""),
        answer(schema=2),
        answer(schema=True),
        answer(outcome="fine"),
        answer(more=SECRET),
        answer(extra_count=-1),
        answer(extra_count="1"),
        answer(extra=["x"] * 21),
        answer(extra=["x" * 129]),
        answer(detail="x" * 8193),
        answer(outcome="extension_changed"),
        answer(missing=["read"]),
        answer(outcome="extension_changed", missing=[SECRET]),
        answer(outcome="extension_changed", different=["read", SECRET]),
        OutputTooLarge("too much"),
        KagentError(KagentErrorCode.REFUSED, "kagent answered INTERNAL"),
    ],
)
def test_anything_else_is_a_failed_extension_with_a_sentence_of_the_core(outcome):
    rejection = rejected(giving(outcome))
    assert rejection.code == "extension_failed"
    assert str(rejection).startswith("files 1.0.0: ")
    assert SECRET not in str(rejection) and "kagent" not in str(rejection)


@pytest.mark.parametrize("verb", ["create", "write_file"])
@pytest.mark.parametrize("code", [KagentErrorCode.REFUSED, KagentErrorCode.UNREACHABLE])
def test_what_kagent_says_of_making_the_sandbox_passes_through(verb, code):
    sandboxes = FakeSandboxes()
    sandboxes.failures[verb] = KagentError(code, "kagent answered")
    with pytest.raises(KagentError) as raised:
        check(sandboxes)
    assert raised.value.code == code
    assert sandboxes.alive == set() and sandboxes.of("run") == []


def test_an_unreachable_kagent_while_the_check_runs_passes_through_and_the_sandbox_is_deleted():
    sandboxes = giving(KagentError(KagentErrorCode.UNREACHABLE, "kagent answered UNAVAILABLE"))
    with pytest.raises(KagentError) as raised:
        check(sandboxes)
    assert raised.value.code == KagentErrorCode.UNREACHABLE
    assert sandboxes.alive == set()


@pytest.mark.parametrize("outcome", [answer(), answer(outcome="extension_timeout")])
def test_a_sandbox_that_cannot_be_deleted_is_logged_and_changes_nothing(outcome, caplog):
    sandboxes = giving(outcome)
    sandboxes.failures["delete"] = KagentError(KagentErrorCode.UNREACHABLE, "kagent answered UNAVAILABLE")
    if outcome == answer():
        assert check(sandboxes) == f"revision-of-{TEMPLATE}"
    else:
        with pytest.raises(Rejection):
            check(sandboxes)
    (record,) = [record for record in caplog.records if "left to expire" in record.message]
    assert record.levelno == logging.WARNING and "sandbox-1" in record.message


def test_what_the_bridge_and_the_process_say_goes_to_the_log_quoted(caplog):
    result = answer(outcome="extension_failed", detail="one\ntwo")
    rejected(giving(ProcessResult(0, result.stdout, b"boom\n")))
    assert "detail='one\\ntwo' stderr=b'boom\\n'" in caplog.text


def test_the_tools_beyond_the_approved_ones_are_logged_quoted_and_change_nothing(caplog):
    caplog.set_level(logging.INFO)
    assert check(giving(answer(extra=["new\nline"], extra_count=30)))
    (record,) = [record for record in caplog.records if "beyond" in record.message]
    assert record.levelno == logging.INFO and "count=30 names=['new\\nline']" in record.message


def test_nothing_is_logged_of_a_check_without_extra_tools(caplog):
    caplog.set_level(logging.INFO)
    check(FakeSandboxes())
    assert caplog.records == []
