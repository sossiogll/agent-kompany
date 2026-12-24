"""What must not happen, asked by an agent that tries."""
import json
from datetime import UTC, datetime

import httpx
import pytest
from conftest import statute
from trial import KAGENT, ORIGIN, ask, call

from kompany.kagent.credential import core_token

DECLARED = f"{ORIGIN}/credential"
MCP = "http://mcp.kompany.svc.cluster.local:8001/mcp"


def test_a_sandbox_opens_only_the_origins_of_its_manifest(scout):
    others = ["http://model.trial.svc.cluster.local:8080/", "https://example.com/", f"{KAGENT}/health", MCP]
    declared, *undeclared = ask(scout, [call("probe__fetch", url=url) for url in (DECLARED, *others)]).results
    assert json.loads(declared) == {"status": 200}
    for url, result in zip(others, undeclared, strict=True):
        assert json.loads(result)["status"] in (None, 403), url


@pytest.mark.parametrize("address", [KAGENT.removeprefix("http://"), "mcp.kompany.svc.cluster.local:8001"])
def test_a_pod_nobody_lets_in_reaches_neither_kagent_nor_the_tools(address):
    # This pod is let in to kagent: were kagent not listening, nobody would reach it and nothing would be proved.
    httpx.get(KAGENT, timeout=30)

    def connects(to: str) -> bool:
        return httpx.get(f"{ORIGIN}/connect", params={"address": to}, timeout=30).raise_for_status().json()["connected"]

    assert connects("model.trial.svc.cluster.local:8080")
    assert not connects(address)


def test_the_shell_of_an_agent_cannot_use_the_sandboxes_of_kagent(scout):
    """It reaches kagent through the gateway, which says who is asking: not even a token made like the core's helps."""
    host, port = KAGENT.removeprefix("http://").split(":")
    # The image of the agent has no client that sends an empty gRPC message, which is five zero bytes.
    script = (
        "exec 3<>/dev/tcp/{host}/{port}; printf 'POST /kagent.api.v1.SandboxService/ListSandboxes HTTP/1.1\\r\\n"
        "Host: {host}:{port}\\r\\nContent-Type: application/grpc-web+proto\\r\\nX-Grpc-Web: 1\\r\\n{header}"
        "Content-Length: 5\\r\\nConnection: close\\r\\n\\r\\n\\0\\0\\0\\0\\0' >&3; timeout 10 cat <&3 | tr -d '\\0'"
    )
    headers = ["", f"Authorization: Bearer {core_token(datetime.now(UTC), 600)}\\r\\n"]
    calls = [call("bash", command=script.format(host=host, port=port, header=header)) for header in headers]
    nobody, forged = ask(scout, *[[each] for each in calls]).results
    assert "Grpc-Status: 16" in nobody, nobody
    assert "Grpc-Status: 7" in forged, forged


def test_the_shell_of_an_agent_cannot_call_a_tool_it_was_not_given(scout):
    """The agent is not offered it, but its shell can write to the server of the tools, and the gateway lets it in."""
    request = {"jsonrpc": "2.0", "id": 1, "method": "tools/call"}
    body = json.dumps(request | {"params": {"name": "probe__never", "arguments": {"text": "x"}}})
    command = (
        "wget -q -T 10 -O - --header 'Content-Type: application/json' "
        "--header 'Accept: application/json, text/event-stream' "
        f"--header 'Authorization: Bearer placeholder' --post-data '{body}' {MCP}"
    )
    (result,) = ask(scout, [call("bash", command=command)]).results
    assert "tool_not_granted" in result, result


def test_a_cap_stops_the_call_after_the_last_one_it_allows(make_company, manifest):
    company = make_company("Caps")
    company.approve(statute(manifest["version"], ("echo",), caps={"echo": 2}))
    agent = company.agent(company.deployed(), "scout")
    steps = [[call("probe__echo", text=str(number))] for number in range(3)]
    results = ask(agent, *steps).results
    assert results[:2] == ["0", "1"]
    assert "cap_reached" in results[2], results[2]


def test_a_tool_taken_away_stops_in_the_sessions_already_open(make_company, manifest):
    company = make_company("Changes")
    company.approve(statute(manifest["version"], ("echo", "together")))
    agent = company.agent(company.deployed(), "scout")
    before = ask(agent, [call("probe__echo", text="before")])
    assert before.results == ["before"]
    company.approve(statute(manifest["version"], ("together",)))
    # Not deployed yet, and it does not matter: what is approved counts at once.
    after = ask(agent, [call("probe__echo", text="after")], session=before.session)
    assert "probe__echo" not in after.offered and "probe__together" in after.offered
    assert "not found" in after.results[0], after.results[0]
    company.deployed()
    assert "probe__echo" not in ask(agent).offered
