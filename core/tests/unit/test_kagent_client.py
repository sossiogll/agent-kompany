import json
import ssl

import httpx
import pytest

from kompany.kagent import (
    AgentSpec,
    Destination,
    HttpKagent,
    KagentError,
    KagentErrorCode,
    ObjectKind,
    ServiceState,
    TemplateSpec,
    render,
    render_policy,
    render_template,
)
from kompany.kagent.client import WATCH_TIMEOUT_MARGIN

TOKEN = "s3cret-token-value"
GROUP = "/apis/api.kagent.dev/v1alpha3/namespaces/agents"
BASE = f"{GROUP}/agents"
AGENT = ObjectKind.AGENT


@pytest.fixture
def token_file(tmp_path):
    path = tmp_path / "token"
    path.write_text(TOKEN + "\n")
    return path


class Server:
    """Answers with the next response and keeps the requests it saw."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


@pytest.fixture(autouse=True)
def cafiles(monkeypatch):
    """The CA files the client was asked to trust; no certificate is needed because the transport is replaced."""
    asked = []
    default = ssl.create_default_context()

    def create_default_context(*, cafile):
        asked.append(cafile)
        return default

    monkeypatch.setattr("kompany.kagent.client.ssl.create_default_context", create_default_context)
    return asked


def make(server, token_file):
    kagent = HttpKagent("https://k8s.example:6443", "agents", str(token_file), "/ca/ca.crt", 5)
    kagent._client._transport = httpx.MockTransport(server)
    return kagent


def client(token_file, tmp_path, *answers):
    server = Server(*answers)
    return make(server, token_file), server


def status(code, reason="", message=""):
    return httpx.Response(code, json={"kind": "Status", "code": code, "reason": reason, "message": message})


def agent() -> dict:
    return render(AgentSpec("ka-0123456789abcdef0123", {"a": "b"}, {}, "p", "m", ("t",), ()), "agents", "claude", "mcp")


def test_apply_patches_with_server_side_apply(token_file, tmp_path):
    kagent, server = client(token_file, tmp_path, httpx.Response(200, json={"metadata": {"name": "ka-a"}}))
    obj = agent()
    kagent.apply(obj)
    (request,) = server.requests
    assert request.method == "PATCH"
    assert request.url.path == f"{BASE}/ka-0123456789abcdef0123"
    assert dict(request.url.params) == {"fieldManager": "kompany", "force": "true"}
    assert request.headers["content-type"] == "application/apply-patch+yaml"
    assert request.headers["authorization"] == f"Bearer {TOKEN}"
    assert json.loads(request.content) == obj


def test_delete_removes_by_name_and_accepts_an_absent_object(token_file, tmp_path):
    kagent, server = client(token_file, tmp_path, httpx.Response(200, json={}), status(404, "NotFound"))
    kagent.delete(AGENT, "ka-a")
    kagent.delete(AGENT, "ka-a")
    assert [(r.method, r.url.path) for r in server.requests] == [("DELETE", f"{BASE}/ka-a")] * 2


def listing(*items, version="7"):
    return httpx.Response(200, json={"metadata": {"resourceVersion": version}, "items": list(items)})


def test_apply_returns_the_state_the_server_holds(token_file, tmp_path):
    served = {
        "metadata": {"name": "ka-a", "generation": 4},
        "status": {"observedGeneration": 3, "conditions": [{"type": "Ready", "status": "False"}]},
    }
    kagent, _ = client(token_file, tmp_path, httpx.Response(200, json=served))
    state = kagent.apply(agent())
    assert (state.name, state.generation, state.observed_generation) == ("ka-a", 4, 3)
    assert state.conditions == (("Ready", "False", None, None),)


def test_list_selects_by_label_and_says_which_version_of_the_list_it_is(token_file, tmp_path):
    kagent, server = client(token_file, tmp_path, listing(version="42"))
    found = kagent.listing(AGENT, {"app.kubernetes.io/managed-by": "kompany", "kompany/organization": "o"})
    assert (found.states, found.resource_version) == ((), "42")
    (request,) = server.requests
    assert (request.method, request.url.path) == ("GET", BASE)
    assert request.url.params["labelSelector"] == "app.kubernetes.io/managed-by=kompany,kompany/organization=o"


def test_list_parses_the_state_and_an_object_with_no_status_yet(token_file, tmp_path):
    items = [
        {
            "metadata": {"name": "ka-a", "generation": 3},
            "status": {
                "observedGeneration": 3,
                "desiredRevision": "r2",
                "latestSuccessfulRevision": "r1",
                "conditions": [
                    {"type": "Ready", "status": "False", "reason": "Progressing", "message": "wait"},
                    {"type": "Accepted", "status": "True"},
                ],
                "warnings": ["tools not limited"],
            },
        },
        {"metadata": {"name": "ka-b", "generation": 1}},
        {"metadata": {"name": "ka-c", "generation": 1}, "status": {}},
    ]
    kagent, _ = client(token_file, tmp_path, listing(*items))
    ready, bare, empty = kagent.listing(AGENT, {}).states
    assert (ready.name, ready.generation, ready.observed_generation) == ("ka-a", 3, 3)
    assert (ready.desired_revision, ready.latest_successful_revision) == ("r2", "r1")
    assert ready.conditions == (("Ready", "False", "Progressing", "wait"), ("Accepted", "True", None, None))
    assert ready.warnings == ("tools not limited",)
    for state in (bare, empty):
        assert (state.observed_generation, state.desired_revision, state.latest_successful_revision) == (None,) * 3
        assert (state.conditions, state.warnings) == ((), ())


def test_the_token_is_read_again_at_every_request(token_file, tmp_path):
    kagent, server = client(token_file, tmp_path, listing(), listing())
    kagent.listing(AGENT, {})
    token_file.write_text("rotated-token\n")
    kagent.listing(AGENT, {})
    assert [r.headers["authorization"] for r in server.requests] == [f"Bearer {TOKEN}", "Bearer rotated-token"]


@pytest.mark.parametrize("code", [400, 401, 403, 404, 409, 422])
def test_an_answer_that_refuses_is_definitive(token_file, tmp_path, code):
    kagent, _ = client(token_file, tmp_path, status(code, "Invalid", "spec.tools is wrong"))
    with pytest.raises(KagentError) as error:
        kagent.apply(agent())
    assert error.value.code == KagentErrorCode.REFUSED
    assert error.value.status == code
    assert str(code) in str(error.value)
    assert "Invalid" in str(error.value) and "spec.tools is wrong" in str(error.value)


@pytest.mark.parametrize("code", [429, 500, 502, 503, 504])
def test_an_answer_that_asks_to_wait_is_unreachable(token_file, tmp_path, code):
    kagent, _ = client(token_file, tmp_path, status(code, "ServiceUnavailable"))
    with pytest.raises(KagentError) as error:
        kagent.listing(AGENT, {})
    assert error.value.code == KagentErrorCode.UNREACHABLE
    assert error.value.status == code


@pytest.mark.parametrize("failure", [httpx.ConnectError("no route"), httpx.ReadTimeout("slow")])
def test_a_connection_that_fails_is_unreachable(token_file, tmp_path, failure):
    kagent, _ = client(token_file, tmp_path, failure)
    with pytest.raises(KagentError) as error:
        kagent.delete(AGENT, "ka-a")
    assert error.value.code == KagentErrorCode.UNREACHABLE
    assert error.value.status is None
    assert error.value.__cause__ is None and error.value.__suppress_context__


def test_an_error_body_that_is_not_a_status_still_gives_an_error(token_file, tmp_path):
    kagent, _ = client(token_file, tmp_path, httpx.Response(502, text="<html>bad gateway</html>"), httpx.Response(403, json=[1]))
    with pytest.raises(KagentError) as html:
        kagent.listing(AGENT, {})
    with pytest.raises(KagentError) as listing:
        kagent.listing(AGENT, {})
    assert (html.value.code, listing.value.code) == (KagentErrorCode.UNREACHABLE, KagentErrorCode.REFUSED)
    assert "bad gateway" not in str(html.value)


def test_no_error_and_no_repr_shows_the_token(token_file, tmp_path):
    echoing = httpx.Response(403, json={"reason": "Forbidden", "message": "denied"}, headers={"x-echo": f"Bearer {TOKEN}"})
    kagent, _ = client(token_file, tmp_path, echoing, httpx.ConnectError(f"cannot connect with {TOKEN}"))
    for call in (lambda: kagent.listing(AGENT, {}), lambda: kagent.listing(AGENT, {})):
        with pytest.raises(KagentError) as error:
            call()
        assert TOKEN not in str(error.value) and TOKEN not in repr(error.value)
    assert TOKEN not in repr(kagent) and TOKEN not in str(vars(kagent).get("_token_file", ""))


def test_the_client_is_closed_by_the_context_manager(token_file, tmp_path):
    with client(token_file, tmp_path)[0] as kagent:
        assert not kagent._client.is_closed
    assert kagent._client.is_closed


def test_the_timeout_and_the_certificate_are_explicit(token_file, tmp_path, cafiles):
    kagent, _ = client(token_file, tmp_path)
    assert cafiles == ["/ca/ca.crt"]
    assert kagent._client.timeout == httpx.Timeout(5)
    assert str(kagent._client.base_url) == "https://k8s.example:6443"


class Stream(httpx.SyncByteStream):
    """A response body that arrives line by line, and says whether it was closed."""

    def __init__(self, *events, failure=None):
        self.lines = [event if isinstance(event, str) else json.dumps(event) for event in events]
        self.failure = failure
        self.sent = 0
        self.closed = False

    def __iter__(self):
        for line in self.lines:
            self.sent += 1
            yield (line + "\n").encode()
        if self.failure:
            raise self.failure

    def close(self):
        self.closed = True


def event(kind, name="ka-a", generation=1):
    return {"type": kind, "object": {"metadata": {"name": name, "generation": generation}}}


def error_event(code, reason="Expired", message="too old"):
    return {"type": "ERROR", "object": {"kind": "Status", "code": code, "reason": reason, "message": message}}


def watching(token_file, tmp_path, *events, failure=None):
    stream = Stream(*events, failure=failure)
    kagent, server = client(token_file, tmp_path, httpx.Response(200, stream=stream))
    return kagent, server, stream


def test_watch_asks_for_the_changes_after_a_version(token_file, tmp_path):
    kagent, server, _ = watching(token_file, tmp_path)
    assert list(kagent.watch(AGENT, {"kompany/organization": "o"}, "42", 30)) == []
    (request,) = server.requests
    assert (request.method, request.url.path) == ("GET", BASE)
    assert dict(request.url.params) == {
        "watch": "true",
        "labelSelector": "kompany/organization=o",
        "resourceVersion": "42",
        "timeoutSeconds": "30",
        "allowWatchBookmarks": "false",
    }
    assert request.headers["authorization"] == f"Bearer {TOKEN}"
    assert request.extensions["timeout"]["read"] == 30 + WATCH_TIMEOUT_MARGIN
    assert request.extensions["timeout"]["connect"] == 5


def test_watch_yields_what_was_added_or_modified_and_ignores_the_rest(token_file, tmp_path):
    kagent, _, stream = watching(
        token_file,
        tmp_path,
        event("ADDED", "ka-a"),
        "",
        event("DELETED", "ka-b"),
        event("MODIFIED", "ka-c", 2),
        event("BOOKMARK", "ka-d"),
    )
    assert [(state.name, state.generation) for state in kagent.watch(AGENT, {}, "1", 5)] == [("ka-a", 1), ("ka-c", 2)]
    assert stream.closed


def test_a_watch_that_reaches_its_timeout_just_ends(token_file, tmp_path):
    kagent, _, stream = watching(token_file, tmp_path, event("ADDED"))
    events = kagent.watch(AGENT, {}, "1", 1)
    assert next(events).name == "ka-a"
    assert list(events) == []
    assert stream.closed


def test_a_version_kagent_forgot_expires_the_watch(token_file, tmp_path):
    kagent, _, stream = watching(token_file, tmp_path, event("ADDED"), error_event(410))
    events = kagent.watch(AGENT, {}, "1", 1)
    assert next(events).name == "ka-a"
    with pytest.raises(KagentError) as error:
        next(events)
    assert (error.value.code, error.value.status) == (KagentErrorCode.EXPIRED, 410)
    assert stream.closed


def test_an_answer_of_410_expires_the_watch_too(token_file, tmp_path):
    kagent, _ = client(token_file, tmp_path, status(410, "Expired", "too old"))
    with pytest.raises(KagentError) as error:
        list(kagent.watch(AGENT, {}, "1", 1))
    assert error.value.code == KagentErrorCode.EXPIRED


def test_any_other_error_event_is_a_refusal(token_file, tmp_path):
    kagent, _, stream = watching(token_file, tmp_path, error_event(403, "Forbidden", "no watch for you"), event("ADDED"))
    with pytest.raises(KagentError) as error:
        list(kagent.watch(AGENT, {}, "1", 1))
    assert error.value.code == KagentErrorCode.REFUSED
    assert "403" in str(error.value) and "Forbidden" in str(error.value) and "no watch for you" in str(error.value)
    assert stream.closed and stream.sent == 1


def test_the_stream_is_closed_when_the_consumer_stops_early(token_file, tmp_path):
    kagent, _, stream = watching(token_file, tmp_path, event("ADDED", "ka-a"), event("ADDED", "ka-b"))
    events = kagent.watch(AGENT, {}, "1", 1)
    next(events)
    assert not stream.closed
    events.close()
    assert stream.closed


def test_a_watch_that_cannot_start_or_breaks_off_is_reported_like_any_other_call(token_file, tmp_path):
    kagent, _, stream = watching(token_file, tmp_path, event("ADDED"), failure=httpx.ReadError(f"broken by {TOKEN}"))
    events = kagent.watch(AGENT, {}, "1", 1)
    next(events)
    with pytest.raises(KagentError) as broken:
        next(events)
    kagent, _ = client(token_file, tmp_path, status(503, "ServiceUnavailable"))
    with pytest.raises(KagentError) as refused:
        list(kagent.watch(AGENT, {}, "1", 1))
    assert (broken.value.code, refused.value.code) == (KagentErrorCode.UNREACHABLE, KagentErrorCode.UNREACHABLE)
    assert TOKEN not in str(broken.value) and broken.value.__cause__ is None
    assert stream.closed


def test_an_event_that_cannot_be_read_is_unreachable(token_file, tmp_path):
    kagent, _, stream = watching(token_file, tmp_path, "not json", event("ADDED"))
    with pytest.raises(KagentError) as error:
        list(kagent.watch(AGENT, {}, "1", 1))
    assert error.value.code == KagentErrorCode.UNREACHABLE
    assert stream.closed


def template_spec() -> TemplateSpec:
    return TemplateSpec(
        "ka-t", {"a": "b"}, {}, "img@sha256:0", {}, (Destination("https://api.example.com", None),), "ka-s"
    )


@pytest.mark.parametrize(
    ("kind", "plural", "obj"),
    [
        (ObjectKind.AGENT, "agents", agent()),
        (ObjectKind.SANDBOX_TEMPLATE, "sandboxtemplates", render_template(template_spec(), "agents", "pool", "s3://x")),
        (ObjectKind.EGRESS_POLICY, "egresspolicies", render_policy(template_spec(), "agents")),
    ],
)
def test_every_kind_has_its_own_path_and_the_same_verbs(token_file, tmp_path, kind, plural, obj):
    served = {"metadata": {"name": obj["metadata"]["name"]}}
    answers = (httpx.Response(200, json=served), httpx.Response(200, json={}), listing(), httpx.Response(200, stream=Stream()))
    kagent, server = client(token_file, tmp_path, *answers)
    kagent.apply(obj)
    kagent.delete(kind, "ka-x")
    kagent.listing(kind, {"a": "b"})
    list(kagent.watch(kind, {"a": "b"}, "1", 1))
    base = f"{GROUP}/{plural}"
    assert [(r.method, r.url.path) for r in server.requests] == [
        ("PATCH", f"{base}/{obj['metadata']['name']}"),
        ("DELETE", f"{base}/ka-x"),
        ("GET", base),
        ("GET", base),
    ]
    assert json.loads(server.requests[0].content)["kind"] == kind


def test_an_object_of_a_kind_the_core_does_not_write_is_not_applied(token_file, tmp_path):
    kagent, server = client(token_file, tmp_path)
    with pytest.raises(ValueError):
        kagent.apply(agent() | {"kind": "Deployment"})
    assert server.requests == []


SERVICE = "/api/v1/namespaces/arr/services/radarr"


def test_a_service_says_its_type_and_whether_it_has_a_selector(token_file, tmp_path):
    plain = {"metadata": {"name": "radarr"}, "spec": {"type": "ClusterIP", "selector": {"app": "radarr"}}}
    alias = {"metadata": {"name": "radarr"}, "spec": {"type": "ExternalName", "externalName": "kagent.kagent"}}
    kagent, server = client(token_file, tmp_path, httpx.Response(200, json=plain), httpx.Response(200, json=alias))
    assert kagent.service("arr", "radarr") == ServiceState("ClusterIP", True)
    assert kagent.service("arr", "radarr") == ServiceState("ExternalName", False)
    assert [(r.method, r.url.path) for r in server.requests] == [("GET", SERVICE)] * 2
    assert server.requests[0].headers["authorization"] == f"Bearer {TOKEN}"


def test_a_service_that_is_not_there_is_none(token_file, tmp_path):
    kagent, _ = client(token_file, tmp_path, status(404, "NotFound"))
    assert kagent.service("arr", "radarr") is None


@pytest.mark.parametrize("code", [401, 403])
def test_a_service_the_core_may_not_read_is_a_refusal_and_not_an_absence(token_file, tmp_path, code):
    kagent, _ = client(token_file, tmp_path, status(code, "Forbidden", "services is forbidden"))
    with pytest.raises(KagentError) as error:
        kagent.service("arr", "radarr")
    assert (error.value.code, error.value.status) == (KagentErrorCode.REFUSED, code)


def test_a_service_that_cannot_be_read_is_unreachable(token_file, tmp_path):
    kagent, _ = client(token_file, tmp_path, httpx.Response(200, json={"metadata": {"name": "radarr"}}), status(503))
    for _ in range(2):
        with pytest.raises(KagentError) as error:
            kagent.service("arr", "radarr")
        assert error.value.code == KagentErrorCode.UNREACHABLE
