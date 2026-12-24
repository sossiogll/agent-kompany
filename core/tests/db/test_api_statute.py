import copy
import json
from datetime import timedelta
from uuid import UUID

import pytest
from support import NOW, agent, canonical_adr, document_hash, events, minimal_with, rich, rows
from support_manifest import register, tool

from kompany.access import issue_setup_code
from kompany.api.body_limit import MAX_REQUEST_BYTES
from kompany.api.deps import owner as owner_dependency
from kompany.api.routes import router
from kompany.ledger.chain import canonical_json
from kompany.org import MAX_DOCUMENT_BYTES, deployments, read_statute

pytestmark = pytest.mark.db

ORGANIZATIONS = "/api/v1/organizations"
PASSWORD = "correct horse battery"
UNKNOWN = "00000000-0000-4000-8000-000000000000"


@pytest.fixture
def session(client, engine, catalog) -> dict[str, str]:
    """The headers of the owner, logged in with a bearer token."""
    with engine.begin() as connection:
        code = issue_setup_code(connection)
    client.post("/api/v1/setup", json={"code": code, "name": "Ada", "email": "ada@example.test", "password": PASSWORD})
    login = client.post(
        "/api/v1/sessions", json={"email": "ada@example.test", "password": PASSWORD, "transport": "bearer"}
    )
    return {"Authorization": f"Bearer {login.json()['token']}"}


@pytest.fixture
def org(client, session) -> str:
    return create(client, session)


def create(client, session, name="Acme") -> str:
    response = client.post(ORGANIZATIONS, json={"name": name}, headers=session)
    assert response.status_code == 201, response.text
    return response.json()["id"]


def statute_url(org: str, tail: str = "") -> str:
    return f"{ORGANIZATIONS}/{org}/statute{tail}"


def save(client, session, org, document, base_version, reason="a reason"):
    return client.put(
        statute_url(org), json={"document": document, "base_version": base_version, "reason": reason}, headers=session
    )


def error(response) -> dict:
    return response.json()["error"]


def test_the_round_of_an_organization_and_its_statute(client, session, engine, adr_example):
    created = client.post(ORGANIZATIONS, json={"name": "Acme"}, headers=session)
    assert created.status_code == 201
    organization = created.json()
    assert set(organization) == {"id", "name", "created_at", "statute_version"}
    assert (organization["name"], organization["statute_version"]) == ("Acme", None)
    org = organization["id"]
    assert client.get(f"{ORGANIZATIONS}/{org}", headers=session).json() == organization

    assert error(client.get(statute_url(org), headers=session))["code"] == "no_statute"
    assert client.get(statute_url(org, "/versions"), headers=session).json() == {"items": [], "next": None}

    saved = save(client, session, org, adr_example, None, "first statute")
    assert saved.status_code == 200, saved.text
    version = saved.json()
    expected = canonical_adr(adr_example)
    assert canonical_json(version["document"]) == canonical_json(expected)
    assert (version["version"], version["proposal_number"], version["reason"]) == (1, 1, "first statute")
    assert version["document_hash"] == document_hash(expected)
    assert set(version) == {
        "version", "proposal_number", "document_hash", "reason", "approved_by", "approved_at", "document",
    }

    assert client.get(statute_url(org), headers=session).json() == version
    assert client.get(statute_url(org, "/versions/1"), headers=session).json() == version
    assert client.get(f"{ORGANIZATIONS}/{org}", headers=session).json()["statute_version"] == 1
    summary = {key: value for key, value in version.items() if key != "document"}
    assert client.get(statute_url(org, "/versions"), headers=session).json() == {"items": [summary], "next": None}


def test_the_statute_read_back_is_the_canonical_form_with_its_numbers(client, session, org, engine):
    saved = save(client, session, org, rich(), None)
    assert saved.status_code == 200, saved.text
    with engine.connect() as connection:
        stored = read_statute(connection, UUID(org))
    assert canonical_json(saved.json()["document"]) == canonical_json(stored)
    assert client.get(statute_url(org), headers=session).json()["document"] == saved.json()["document"]


def test_a_stale_save_is_a_conflict_and_writes_nothing(client, session, org, engine, adr_example):
    assert save(client, session, org, adr_example, None).status_code == 200
    before = events(engine)
    for base_version in (None, 2):
        refused = save(client, session, org, rich(), base_version)
        assert refused.status_code == 409
        assert error(refused)["code"] == "stale_proposal"
    assert events(engine) == before
    assert save(client, session, org, rich(), 1).json()["version"] == 2
    assert [item["version"] for item in client.get(statute_url(org, "/versions"), headers=session).json()["items"]] == [2, 1]


def test_the_versions_are_in_pages(client, session, org):
    for n in range(1, 6):
        assert save(client, session, org, minimal_with(mission=f"v{n}"), n - 1 or None, f"r{n}").status_code == 200

    def page(**query):
        response = client.get(statute_url(org, "/versions"), params=query, headers=session)
        assert response.status_code == 200
        return [item["version"] for item in response.json()["items"]], response.json()["next"]

    assert page(limit=2) == ([5, 4], 4)
    assert page(limit=2, before=4) == ([3, 2], 2)
    assert page(limit=2, before=2) == ([1], None)
    assert page(limit=5) == ([5, 4, 3, 2, 1], None)
    assert page(limit=4) == ([5, 4, 3, 2], 2)
    assert page() == ([5, 4, 3, 2, 1], None)
    assert page(before=1) == ([], None)


def test_the_organizations_are_in_pages_by_creation(client, session, clock):
    first = [create(client, session, f"early {n}") for n in range(3)]
    clock.advance(timedelta(minutes=1))
    second = [create(client, session, f"late {n}") for n in range(2)]
    expected = sorted(first) + sorted(second)

    def page(**query):
        response = client.get(ORGANIZATIONS, params=query, headers=session)
        assert response.status_code == 200
        return [item["id"] for item in response.json()["items"]], response.json()["next"]

    ids, cursor = page(limit=2)
    assert (ids, cursor) == (expected[:2], expected[1])
    ids, cursor = page(limit=2, after=cursor)
    assert (ids, cursor) == (expected[2:4], expected[3])
    assert page(limit=2, after=cursor) == (expected[4:], None)
    assert page(limit=5) == (expected, None)
    assert page() == (expected, None)
    assert page(after=expected[4]) == ([], None)


@pytest.mark.parametrize("query", [{"limit": 0}, {"limit": 101}, {"limit": "x"}])
def test_a_bad_page_size_is_an_invalid_request(client, session, query):
    for url in (ORGANIZATIONS, statute_url(UNKNOWN, "/versions")):
        response = client.get(url, params=query, headers=session)
        assert (response.status_code, error(response)["code"]) == (422, "invalid_request")


def test_a_cursor_that_is_not_a_uuid_is_an_invalid_request(client, session):
    response = client.get(ORGANIZATIONS, params={"after": "not-a-uuid"}, headers=session)
    assert (response.status_code, error(response)["code"]) == (422, "invalid_request")


def test_an_unknown_cursor_is_not_found(client, session, org):
    response = client.get(ORGANIZATIONS, params={"after": "00000000-0000-4000-8000-000000000000"}, headers=session)
    assert (response.status_code, error(response)["code"]) == (404, "unknown_organization")


def test_a_bad_before_is_an_invalid_request(client, session, org):
    response = client.get(statute_url(org, "/versions"), params={"before": 0}, headers=session)
    assert (response.status_code, error(response)["code"]) == (422, "invalid_request")


@pytest.mark.parametrize(
    "method, tail, body",
    [
        ("GET", "", None),
        ("GET", "/statute", None),
        ("POST", "/statute/changes", {"document": minimal_with()}),
        ("PUT", "/statute", {"document": minimal_with(), "base_version": None, "reason": "r"}),
        ("GET", "/statute/versions", None),
        ("GET", "/statute/versions/1", None),
        ("GET", "/statute/deployment", None),
        ("GET", "/statute/versions/1/deployment", None),
        ("POST", "/statute/versions/1/deployment/retry", None),
        ("POST", "/statute/reapply", {"base_version": 1, "reason": "r"}),
    ],
)
def test_an_unknown_organization_is_not_found_by_every_route(client, session, method, tail, body):
    response = client.request(method, f"{ORGANIZATIONS}/{UNKNOWN}{tail}", json=body, headers=session)
    assert (response.status_code, error(response)["code"]) == (404, "unknown_organization")


def test_a_version_that_does_not_exist_is_not_found(client, session, org, adr_example):
    save(client, session, org, adr_example, None)
    for version in (0, 2):
        response = client.get(statute_url(org, f"/versions/{version}"), headers=session)
        assert (response.status_code, error(response)["code"]) == (404, "unknown_version")
    assert client.get(statute_url(org, "/versions/x"), headers=session).status_code == 422


ROUTES = [
    ("POST", ORGANIZATIONS, {"name": "Acme"}),
    ("GET", ORGANIZATIONS, None),
    ("GET", f"{ORGANIZATIONS}/{UNKNOWN}", None),
    ("GET", statute_url(UNKNOWN), None),
    ("POST", statute_url(UNKNOWN, "/changes"), {"document": {}}),
    ("PUT", statute_url(UNKNOWN), {"document": {}, "base_version": None, "reason": "r"}),
    ("GET", statute_url(UNKNOWN, "/versions"), None),
    ("GET", statute_url(UNKNOWN, "/versions/1"), None),
    ("GET", statute_url(UNKNOWN, "/deployment"), None),
    ("GET", statute_url(UNKNOWN, "/versions/1/deployment"), None),
    ("POST", statute_url(UNKNOWN, "/versions/1/deployment/retry"), None),
    ("POST", statute_url(UNKNOWN, "/reapply"), {"base_version": 1, "reason": "r"}),
]


@pytest.mark.parametrize("method, url, body", ROUTES)
def test_every_route_needs_a_session(client, engine, method, url, body):
    response = client.request(method, url, json=body)
    assert (response.status_code, error(response)["code"]) == (401, "not_authenticated")
    assert rows(engine, "SELECT count(*) FROM kompany.organization") == [(0,)]


def test_every_route_of_the_organizations_asks_for_the_owner():
    def dependencies(dependant):
        for sub in dependant.dependencies:
            yield sub.call
            yield from dependencies(sub)

    routes = [route for route in router.routes if route.path.startswith(ORGANIZATIONS)]
    assert len(routes) == 12
    assert all(owner_dependency in set(dependencies(route.dependant)) for route in routes)


def test_changes_on_the_first_statute_add_every_field_and_write_nothing(client, session, org, engine, adr_example):
    before = (events(engine), rows(engine, "SELECT count(*) FROM kompany.policy_version"), rows(engine, "SELECT count(*) FROM kompany.policy"))
    response = client.post(statute_url(org, "/changes"), json={"document": adr_example}, headers=session)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["base_version"] is None
    assert [change["path"] for change in body["changes"]] == sorted(canonical_adr(adr_example))
    assert all(change["kind"] == "added" and change["before"] is None for change in body["changes"])
    assert {change["path"] for change in body["changes"] if change["widens"]} == {"actions", "agents", "extensions"}
    assert body["extensions"] == [
        {
            "name": "github",
            "version": "1.2.0",
            "origins": [{"origin": "https://api.example.com", "credential": "token"}],
            "tools": [
                {"name": "count_open_issues", "effect": "read"},
                {"name": "create_pull_request", "effect": "read"},
                {"name": "get_issue", "effect": "read"},
            ],
        }
    ]
    assert (events(engine), rows(engine, "SELECT count(*) FROM kompany.policy_version"), rows(engine, "SELECT count(*) FROM kompany.policy")) == before


def test_changes_after_a_modification_say_what_widens(client, session, org, engine, adr_example):
    save(client, session, org, adr_example, None)
    modified = copy.deepcopy(adr_example)
    modified["budget"]["monthly"] = 45
    modified["actions"]["github.create_pull_request"]["caps"] = [{"max": 8, "per": "day"}]
    modified["mission"] = "Another mission"
    before = events(engine)
    response = client.post(statute_url(org, "/changes"), json={"document": modified}, headers=session)
    assert response.status_code == 200, response.text
    assert response.json() == {
        "base_version": 1,
        "changes": [
            {"path": "actions[github.create_pull_request].caps[day]", "kind": "changed", "before": 5, "after": 8, "widens": True},
            {"path": "budget.monthly", "kind": "changed", "before": 30, "after": 45, "widens": True},
            {
                "path": "mission", "kind": "changed", "before": adr_example["mission"], "after": "Another mission",
                "widens": False,
            },
        ],
        "extensions": [],
    }
    assert events(engine) == before
    assert client.get(statute_url(org), headers=session).json()["document"]["mission"] == adr_example["mission"]


def test_changes_of_the_statute_in_force_are_none(client, session, org, adr_example):
    save(client, session, org, adr_example, None)
    response = client.post(statute_url(org, "/changes"), json={"document": adr_example}, headers=session)
    assert response.json() == {"base_version": 1, "changes": [], "extensions": []}


GITHUB_TOOLS = ["get_issue", "count_open_issues", "create_pull_request"]


def moved_to(engine, version, egress):
    """A second version of `github` with the tools of the first and the origins given."""
    with engine.begin() as connection:
        schema = {"type": "object", "properties": {"repository": {}, "number": {}, "title": {}}}
        register(connection, "github", version, [tool(name, "", schema) for name in GITHUB_TOOLS], egress=egress)


def summaries(client, session, org, document):
    response = client.post(statute_url(org, "/changes"), json={"document": document}, headers=session)
    assert response.status_code == 200, response.text
    return response.json()["extensions"]


def test_changes_show_the_extension_that_moves_to_another_version_and_not_the_ones_that_stay(
    client, session, org, engine, adr_example
):
    moved_to(
        engine,
        "1.3.0",
        [
            {"origin": "https://b.example.com", "credential": {"name": "second", "header": "X-Key"}},
            {"origin": "https://a.example.com"},
        ],
    )
    document = copy.deepcopy(adr_example)
    document["extensions"]["files"] = "1.0.0"
    document["actions"]["files.read"] = {"class": "free"}
    save(client, session, org, document, None)
    assert summaries(client, session, org, document) == []
    document["extensions"]["github"] = "1.3.0"
    (moved,) = summaries(client, session, org, document)
    assert moved == {
        "name": "github",
        "version": "1.3.0",
        "origins": [
            {"origin": "https://a.example.com", "credential": None},
            {"origin": "https://b.example.com", "credential": "second"},
        ],
        "tools": [
            {"name": "count_open_issues", "effect": "read"},
            {"name": "create_pull_request", "effect": "read"},
            {"name": "get_issue", "effect": "read"},
        ],
    }


def test_changes_show_the_extension_that_is_added_and_not_the_one_that_is_removed(client, session, org, engine, adr_example):
    document = copy.deepcopy(adr_example)
    document["extensions"]["files"] = "1.0.0"
    document["actions"]["files.read"] = {"class": "free"}
    save(client, session, org, document, None)
    removed = copy.deepcopy(adr_example)
    assert summaries(client, session, org, removed) == []
    document_without_files = copy.deepcopy(adr_example)
    save(client, session, org, document_without_files, 1)
    assert [item["name"] for item in summaries(client, session, org, document)] == ["files"]


def test_the_extensions_of_a_document_are_listed_by_name(client, session, org, engine, adr_example):
    document = copy.deepcopy(adr_example)
    document["extensions"]["files"] = "1.0.0"
    document["actions"]["files.read"] = {"class": "free"}
    assert [item["name"] for item in summaries(client, session, org, document)] == ["files", "github"]


def refusals() -> list:
    def with_(**changes):
        return minimal_with(**changes)

    adr_free = {"schema": 2}
    return [
        pytest.param(with_(mission=1), "invalid_document", "mission", None, id="a field of the wrong type"),
        pytest.param([], "invalid_document", "", None, id="a document that is not an object"),
        pytest.param(adr_free, "unsupported_schema", "schema", None, id="another schema"),
        pytest.param(
            with_(goals=[{"id": "g", "title": "G", "for": "all", "cadence": {"every": "daily"}, "state": "active"}]),
            "invalid_document", "goals[0].cadence.every", None, id="a cadence that is not known",
        ),
        pytest.param(
            with_(agents=[agent("a", "a")]), "org_chart_cycle", "agents[0]", None, id="a cycle in the org chart"
        ),
        pytest.param(
            with_(agents=[agent("dev", tools={"plan": ["github.count_open_issues"]})]),
            "missing_reference", None, "tool_grant_organization_id_extension_tool_fkey", id="a grant without a rule",
        ),
        pytest.param(
            with_(agents=[agent("dev"), agent("other", name="DEV")]), "duplicate", None, "agent_name_key", id="a duplicate name"
        ),
    ]


@pytest.mark.parametrize("document, code, path, constraint", refusals())
@pytest.mark.parametrize("route", ["save", "changes"])
def test_a_refused_document_says_where_and_why(client, session, org, engine, route, document, code, path, constraint):
    before = events(engine)
    if route == "save":
        response = save(client, session, org, document, None)
    else:
        response = client.post(statute_url(org, "/changes"), json={"document": document}, headers=session)
    assert response.status_code == 422, response.text
    body = error(response)
    assert body["code"] == code
    assert body.get("path") == path
    assert body.get("constraint") == constraint
    assert (path is None) == ("path" not in body) and (constraint is None) == ("constraint" not in body)
    assert events(engine) == before
    assert rows(engine, "SELECT count(*) FROM kompany.policy") == [(0,)]


def test_a_document_too_large_is_refused_below_the_body_cap(client, session, org):
    document = minimal_with(mission="x" * 4000, extensions={f"e{n}": "1" for n in range(30000)})
    assert MAX_DOCUMENT_BYTES < len(json.dumps(document)) < MAX_REQUEST_BYTES
    response = save(client, session, org, document, None)
    assert (response.status_code, error(response)["code"]) == (422, "document_too_large")
    assert "path" not in error(response)


@pytest.mark.parametrize(
    "body",
    [
        {"document": minimal_with(), "reason": "r"},
        {"document": minimal_with(), "base_version": None},
        {"base_version": None, "reason": "r"},
        {"document": minimal_with(), "base_version": 0, "reason": "r"},
        {"document": minimal_with(), "base_version": "1", "reason": "r"},
        {"document": minimal_with(), "base_version": None, "reason": "r" * 1001},
        {"document": minimal_with(), "base_version": None, "reason": "a\x00b"},
        {"document": minimal_with(), "base_version": None, "reason": "r", "extra": 1},
    ],
)
def test_a_malformed_save_is_an_invalid_request(client, session, org, body):
    response = client.put(statute_url(org), json=body, headers=session)
    assert (response.status_code, error(response)["code"]) == (422, "invalid_request")
    assert "path" not in error(response)


def test_a_save_with_the_longest_reason_and_an_unusual_base_is_accepted(client, session, org):
    assert save(client, session, org, minimal_with(), None, "r" * 1000).status_code == 200


@pytest.mark.parametrize("name", ["", "x" * 121, "a\x00b", 5, None])
def test_an_organization_name_out_of_bounds_is_an_invalid_request(client, session, name):
    response = client.post(ORGANIZATIONS, json={"name": name}, headers=session)
    assert (response.status_code, error(response)["code"]) == (422, "invalid_request")


def test_an_organization_name_at_the_bounds_is_accepted(client, session):
    for name in ("x", "x" * 120):
        assert client.post(ORGANIZATIONS, json={"name": name}, headers=session).status_code == 201


def test_the_organization_is_recorded_in_the_ledger(client, session, engine):
    response = client.post(ORGANIZATIONS, json={"name": "Acme"}, headers=session)
    assert events(engine)[-1] == ("org.organization_created", {"organization_id": response.json()["id"]})
    assert response.json()["created_at"].startswith(NOW.strftime("%Y-%m-%dT%H:%M"))


def padded(size: int) -> bytes:
    body = b'{"name":"x"}'
    return body + b" " * (size - len(body))


def test_a_body_at_the_cap_is_accepted(client, session):
    response = client.post(
        ORGANIZATIONS, content=padded(MAX_REQUEST_BYTES), headers={**session, "Content-Type": "application/json"}
    )
    assert response.status_code == 201


def test_a_declared_body_over_the_cap_is_refused(client, session, engine):
    response = client.post(
        ORGANIZATIONS, content=padded(MAX_REQUEST_BYTES + 1), headers={**session, "Content-Type": "application/json"}
    )
    assert (response.status_code, error(response)["code"]) == (413, "request_too_large")
    assert rows(engine, "SELECT count(*) FROM kompany.organization") == [(0,)]


def test_a_chunked_body_over_the_cap_is_refused(client, session, engine):
    body = padded(MAX_REQUEST_BYTES + 1)
    chunks = (body[start : start + 65536] for start in range(0, len(body), 65536))
    response = client.post(ORGANIZATIONS, content=chunks, headers={**session, "Content-Type": "application/json"})
    assert "content-length" not in response.request.headers
    assert (response.status_code, error(response)["code"]) == (413, "request_too_large")
    assert rows(engine, "SELECT count(*) FROM kompany.organization") == [(0,)]


def test_a_chunked_body_at_the_cap_is_accepted(client, session):
    body = padded(MAX_REQUEST_BYTES)
    chunks = (body[start : start + 65536] for start in range(0, len(body), 65536))
    response = client.post(ORGANIZATIONS, content=chunks, headers={**session, "Content-Type": "application/json"})
    assert "content-length" not in response.request.headers
    assert response.status_code == 201


def test_the_cap_applies_to_every_route(client):
    response = client.post("/api/v1/setup", content=b" " * (MAX_REQUEST_BYTES + 1), headers={"Content-Type": "application/json"})
    assert (response.status_code, error(response)["code"]) == (413, "request_too_large")


DEPLOYMENT_FIELDS = {
    "version", "state", "error_code", "error_message", "attempts", "updated_at", "in_force_at", "next_attempt_at",
    "agents",
}
REVISION = deployments.RecordedRevision(
    "dev", "plan", "ka-0123456789abcdef0123", "r1", {"free": ["github.get_issue"], "approval": []}
)


def deployment_url(org: str, version: int, tail: str = "") -> str:
    return statute_url(org, f"/versions/{version}/deployment{tail}")


def move(engine, function, *args):
    with engine.begin() as connection:
        return function(connection, UUID(args[0]), *args[1:])


def put_in_force(engine, org, version, revisions=(REVISION,)):
    assert move(engine, deployments.start, org, version, NOW)
    assert move(engine, deployments.put_in_force, org, version, list(revisions), [], NOW)


def reject(engine, org, version):
    assert move(engine, deployments.start, org, version, NOW)
    assert move(engine, deployments.reject, org, version, "kagent_refused", "Accepted is False", NOW)


def test_an_organization_with_no_statute_has_no_deployment(client, session, org):
    response = client.get(statute_url(org, "/deployment"), headers=session)
    assert (response.status_code, response.json()) == (200, {"latest": None, "in_force": None})
    assert error(client.get(deployment_url(org, 1), headers=session))["code"] == "unknown_version"


def test_a_version_just_approved_is_pending_with_no_agents(client, session, org):
    save(client, session, org, minimal_with(), None)
    pending = client.get(deployment_url(org, 1), headers=session)
    assert pending.status_code == 200, pending.text
    assert set(pending.json()) == DEPLOYMENT_FIELDS
    assert pending.json() | {"updated_at": None} == {
        "version": 1, "state": "pending", "error_code": None, "error_message": None, "attempts": 0,
        "updated_at": None, "in_force_at": None, "next_attempt_at": None, "agents": [],
    }
    assert client.get(statute_url(org, "/deployment"), headers=session).json() == {
        "latest": pending.json(), "in_force": None,
    }


def test_a_version_in_force_shows_what_kagent_prepared_for_each_agent(client, session, org, engine):
    save(client, session, org, minimal_with(), None)
    other = deployments.RecordedRevision(
        "dev", "build", "ka-fffffffffffffffffff0", "r2", {"free": [], "approval": ["github.create_pull_request"]}
    )
    put_in_force(engine, org, 1, [REVISION, other])
    shown = client.get(deployment_url(org, 1), headers=session).json()
    assert (shown["state"], shown["attempts"], shown["in_force_at"] is not None) == ("in_force", 1, True)
    assert shown["agents"] == [
        {
            "agent_id": "dev", "phase_id": "build", "kagent_name": "ka-fffffffffffffffffff0", "revision": "r2",
            "tools": {"free": [], "approval": ["github.create_pull_request"]},
        },
        {
            "agent_id": "dev", "phase_id": "plan", "kagent_name": "ka-0123456789abcdef0123", "revision": "r1",
            "tools": {"free": ["github.get_issue"], "approval": []},
        },
    ]
    assert client.get(statute_url(org, "/deployment"), headers=session).json() == {"latest": shown, "in_force": shown}


def test_a_newer_version_waits_while_the_older_one_stays_in_force(client, session, org, engine):
    save(client, session, org, minimal_with(), None)
    put_in_force(engine, org, 1)
    save(client, session, org, rich(), 1)
    shown = client.get(statute_url(org, "/deployment"), headers=session).json()
    assert (shown["latest"]["version"], shown["latest"]["state"], shown["latest"]["agents"]) == (2, "pending", [])
    assert (shown["in_force"]["version"], len(shown["in_force"]["agents"])) == (1, 1)


def test_a_rejection_says_why_and_a_retry_puts_it_back_to_pending(client, session, org, engine):
    save(client, session, org, minimal_with(), None)
    reject(engine, org, 1)
    rejected = client.get(deployment_url(org, 1), headers=session).json()
    assert (rejected["state"], rejected["error_code"], rejected["error_message"], rejected["attempts"]) == (
        "rejected", "kagent_refused", "Accepted is False", 1,
    )
    retried = client.post(deployment_url(org, 1, "/retry"), headers=session)
    assert retried.status_code == 200, retried.text
    assert (retried.json()["state"], retried.json()["error_code"], retried.json()["attempts"]) == ("pending", None, 0)
    assert client.get(deployment_url(org, 1), headers=session).json() == retried.json()
    kind, data = events(engine)[-1]
    assert (kind, data["version"], data["organization_id"]) == ("org.policy_retry_requested", 1, org)


def test_a_version_that_is_not_rejected_is_not_retried(client, session, org, engine):
    save(client, session, org, minimal_with(), None)
    before = events(engine)
    refused = client.post(deployment_url(org, 1, "/retry"), headers=session)
    assert (refused.status_code, error(refused)["code"]) == (409, "not_rejected")
    assert events(engine) == before


def test_a_superseded_rejection_is_not_retried(client, session, org, engine):
    save(client, session, org, minimal_with(), None)
    reject(engine, org, 1)
    save(client, session, org, rich(), 1)
    refused = client.post(deployment_url(org, 1, "/retry"), headers=session)
    assert (refused.status_code, error(refused)["code"]) == (409, "not_rejected")
    assert client.get(deployment_url(org, 1), headers=session).json()["state"] == "superseded"


def test_a_deployment_that_does_not_exist_is_not_found(client, session, org):
    save(client, session, org, minimal_with(), None)
    for version in (0, 2):
        for response in (
            client.get(deployment_url(org, version), headers=session),
            client.post(deployment_url(org, version, "/retry"), headers=session),
        ):
            assert (response.status_code, error(response)["code"]) == (404, "unknown_version")
    for response in (
        client.get(deployment_url(org, "x"), headers=session),
        client.post(deployment_url(org, "x", "/retry"), headers=session),
    ):
        assert response.status_code == 422


def reapply_url(org: str) -> str:
    return statute_url(org, "/reapply")


def test_a_statute_in_force_is_applied_again_as_a_new_version_with_the_reason_given(client, session, org, engine, adr_example):
    save(client, session, org, adr_example, None)
    put_in_force(engine, org, 1)
    response = client.post(reapply_url(org), json={"base_version": 1, "reason": "kagent was updated"}, headers=session)
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["version"], body["reason"]) == (2, "kagent was updated")
    assert body["document"] == client.get(statute_url(org, "/versions/1"), headers=session).json()["document"]
    assert body == client.get(statute_url(org), headers=session).json()
    shown = client.get(statute_url(org, "/deployment"), headers=session).json()
    assert (shown["latest"]["version"], shown["latest"]["state"], shown["in_force"]["version"]) == (2, "pending", 1)


@pytest.mark.parametrize("moves", ["pending", "applying", "rejected"])
def test_a_version_that_is_not_in_force_answers_409_and_says_its_state(client, session, org, engine, moves):
    save(client, session, org, minimal_with(), None)
    if moves == "applying":
        assert move(engine, deployments.start, org, 1, NOW)
    if moves == "rejected":
        reject(engine, org, 1)
    before = events(engine)
    refused = client.post(reapply_url(org), json={"base_version": 1, "reason": "r"}, headers=session)
    assert (refused.status_code, error(refused)["code"]) == (409, "not_in_force")
    assert moves in error(refused)["message"]
    assert events(engine) == before


def test_an_old_base_version_is_stale(client, session, org, engine):
    save(client, session, org, minimal_with(), None)
    put_in_force(engine, org, 1)
    save(client, session, org, rich(), 1)
    refused = client.post(reapply_url(org), json={"base_version": 1, "reason": "r"}, headers=session)
    assert (refused.status_code, error(refused)["code"]) == (409, "stale_proposal")


def test_an_organization_without_a_statute_has_nothing_to_apply_again(client, session, org):
    refused = client.post(reapply_url(org), json={"base_version": 1, "reason": "r"}, headers=session)
    assert (refused.status_code, error(refused)["code"]) == (404, "no_statute")


@pytest.mark.parametrize(
    "body",
    [
        {"reason": "r"},
        {"base_version": 1},
        {"base_version": 0, "reason": "r"},
        {"base_version": None, "reason": "r"},
        {"base_version": "1", "reason": "r"},
        {"base_version": 1, "reason": "x" * 1001},
        {"base_version": 1, "reason": "a\u0000b"},
        {"base_version": 1, "reason": "r", "document": {}},
    ],
)
def test_the_body_is_strict(client, session, org, engine, body):
    save(client, session, org, minimal_with(), None)
    put_in_force(engine, org, 1)
    refused = client.post(reapply_url(org), json=body, headers=session)
    assert (refused.status_code, error(refused)["code"]) == (422, "invalid_request")
    assert rows(engine, "SELECT count(*) FROM kompany.policy_approval") == [(1,)]
