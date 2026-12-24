"""A call from the agent to the tool and back, through admission, sandbox and bridge."""
import hashlib
import json
import ssl

import httpx
from conftest import GRANTED, statute
from trial import TOOL_SECONDS, ask, call


def test_the_agent_is_offered_the_tools_of_the_statute_and_no_other(scout):
    offered = ask(scout).offered
    assert [name for name in offered if name.startswith("probe__")] == sorted(f"probe__{tool}" for tool in GRANTED)


def test_the_sessions_of_this_installation_are_signed_with_es384():
    """What the other tests prove about the token holds for ES384 only if this is what kagent signs with."""
    keys = httpx.get(
        "https://idp.ate-system.svc/openid/v1/jwks", verify=ssl.create_default_context(cafile="/idp/ca.pem")
    ).raise_for_status()
    assert [key["alg"] for key in keys.json()["keys"]] == ["ES384"]


def test_a_call_reaches_the_tool_and_its_answer_comes_back(scout):
    text = "perché \"no\"\n" * 100
    first = ask(scout, [call("probe__echo", text=text)])
    again = ask(scout, [call("probe__echo", text=text)], session=first.session)
    assert first.results == again.results == [text]
    print(f"first call of a session: {first.seconds:.1f} s; the next: {again.seconds:.1f} s")
    assert first.seconds < TOOL_SECONDS


def test_calls_made_at_once_share_one_sandbox_and_sessions_do_not(scout):
    marks = ["a", "b"]
    first = ask(scout, [call("probe__together", mark=mark) for mark in marks])
    assert [json.loads(result) for result in first.results] == [marks, marks]
    (other,) = ask(scout, [call("probe__together", mark="c")]).results
    assert json.loads(other) == ["c"]


def test_the_credential_reaches_the_origin_and_is_not_in_the_sandbox(scout, credential):
    received, found = ask(scout, [call("probe__credential")], [call("probe__search", halves=credential)]).results
    assert json.loads(received)["sha256"] == hashlib.sha256(f"Bearer {''.join(credential)}".encode()).hexdigest()
    looked = json.loads(found)
    print(f"bytes read of its own memory: {looked['own'][0]}; of the other processes: {looked['memories']}")
    assert looked["found"] == [] and looked["read"] > 0 and looked["uid"] == 65534
    assert looked["own"][1], "looking in a memory does not work, so finding nothing there proves nothing"


def test_the_search_finds_what_is_there(scout):
    """Without it, a search that never finds anything would pass the test above."""
    (found,) = ask(scout, [call("probe__search", halves=["TOKEN=", "placeholder"])]).results
    assert json.loads(found)["found"]


def test_the_server_of_github_passes_the_check(owner, make_company, kubernetes, github):
    """A real server in a real sandbox: the version is in force only if its tools are the ones of the manifest."""
    owner.register(github)
    company = make_company("GitHub")
    kubernetes.create_secret(company.secret_name("github"), {"token": "not-a-token"})
    tools = [tool["name"] for tool in github["tools"]]
    company.approve(statute(github["version"], tuple(tools), extension="github"))
    agent = company.agent(company.deployed(), "scout")
    assert [name for name in ask(agent).offered if name.startswith("github__")] == [f"github__{tool}" for tool in tools]
