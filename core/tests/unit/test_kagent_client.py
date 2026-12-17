import json
import ssl

import httpx
import pytest

from kompany.kagent import AgentSpec, HttpKagent, KagentError, KagentErrorCode, render

TOKEN = "s3cret-token-value"
BASE = "/apis/api.kagent.dev/v1alpha3/namespaces/agents/agents"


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
    kagent, server = client(token_file, tmp_path, httpx.Response(200, json={}))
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
    kagent.delete("ka-a")
    kagent.delete("ka-a")
    assert [(r.method, r.url.path) for r in server.requests] == [("DELETE", f"{BASE}/ka-a")] * 2


def test_list_selects_by_label(token_file, tmp_path):
    kagent, server = client(token_file, tmp_path, httpx.Response(200, json={"items": []}))
    assert kagent.agents({"app.kubernetes.io/managed-by": "kompany", "kompany/organization": "o"}) == []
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
    kagent, _ = client(token_file, tmp_path, httpx.Response(200, json={"items": items}))
    ready, bare, empty = kagent.agents({})
    assert (ready.name, ready.generation, ready.observed_generation) == ("ka-a", 3, 3)
    assert (ready.desired_revision, ready.latest_successful_revision) == ("r2", "r1")
    assert ready.conditions == (("Ready", "False", "Progressing", "wait"), ("Accepted", "True", None, None))
    assert ready.warnings == ("tools not limited",)
    for state in (bare, empty):
        assert (state.observed_generation, state.desired_revision, state.latest_successful_revision) == (None,) * 3
        assert (state.conditions, state.warnings) == ((), ())


def test_the_token_is_read_again_at_every_request(token_file, tmp_path):
    kagent, server = client(token_file, tmp_path, httpx.Response(200, json={"items": []}), httpx.Response(200, json={"items": []}))
    kagent.agents({})
    token_file.write_text("rotated-token\n")
    kagent.agents({})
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
        kagent.agents({})
    assert error.value.code == KagentErrorCode.UNREACHABLE
    assert error.value.status == code


@pytest.mark.parametrize("failure", [httpx.ConnectError("no route"), httpx.ReadTimeout("slow")])
def test_a_connection_that_fails_is_unreachable(token_file, tmp_path, failure):
    kagent, _ = client(token_file, tmp_path, failure)
    with pytest.raises(KagentError) as error:
        kagent.delete("ka-a")
    assert error.value.code == KagentErrorCode.UNREACHABLE
    assert error.value.status is None
    assert error.value.__cause__ is None and error.value.__suppress_context__


def test_an_error_body_that_is_not_a_status_still_gives_an_error(token_file, tmp_path):
    kagent, _ = client(token_file, tmp_path, httpx.Response(502, text="<html>bad gateway</html>"), httpx.Response(403, json=[1]))
    with pytest.raises(KagentError) as html:
        kagent.agents({})
    with pytest.raises(KagentError) as listing:
        kagent.agents({})
    assert (html.value.code, listing.value.code) == (KagentErrorCode.UNREACHABLE, KagentErrorCode.REFUSED)
    assert "bad gateway" not in str(html.value)


def test_no_error_and_no_repr_shows_the_token(token_file, tmp_path):
    echoing = httpx.Response(403, json={"reason": "Forbidden", "message": "denied"}, headers={"x-echo": f"Bearer {TOKEN}"})
    kagent, _ = client(token_file, tmp_path, echoing, httpx.ConnectError(f"cannot connect with {TOKEN}"))
    for call in (lambda: kagent.agents({}), lambda: kagent.agents({})):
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
