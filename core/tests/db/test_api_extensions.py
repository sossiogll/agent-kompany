import json
from uuid import uuid4

import pytest
from support import events, rows
from support_manifest import IMAGE, manifest_document, tool

from kompany.access import Account, issue_setup_code
from kompany.api.body_limit import MAX_REQUEST_BYTES
from kompany.api.deps import Authenticated, authenticated
from kompany.api.deps import owner as owner_dependency
from kompany.api.routes import router

pytestmark = pytest.mark.db

EXTENSIONS = "/api/v1/extensions"
PASSWORD = "correct horse battery"


@pytest.fixture
def session(client, engine) -> dict[str, str]:
    with engine.begin() as connection:
        code = issue_setup_code(connection)
    client.post("/api/v1/setup", json={"code": code, "name": "Ada", "email": "ada@example.test", "password": PASSWORD})
    login = client.post(
        "/api/v1/sessions", json={"email": "ada@example.test", "password": PASSWORD, "transport": "bearer"}
    )
    return {"Authorization": f"Bearer {login.json()['token']}"}


def error(response) -> dict:
    return response.json()["error"]


def post(client, session, **changes):
    return client.post(EXTENSIONS, json=manifest_document(**changes), headers=session)


def url(extension="files", version="1.0.0") -> str:
    return f"{EXTENSIONS}/{extension}/versions/{version}"


def test_a_new_version_is_201_and_the_same_manifest_again_is_200_without_a_second_entry(client, session, engine):
    first = post(client, session)
    assert first.status_code == 201, first.text
    again = post(client, session)
    assert again.status_code == 200, again.text
    assert again.json() == first.json()
    assert [kind for kind, _ in events(engine) if kind == "catalog.version_registered"] == ["catalog.version_registered"]


def test_the_answer_is_the_manifest_in_canonical_form_with_its_hash(client, session):
    response = post(
        client,
        session,
        tools=[tool("write", "W"), tool("read", "R")],
        egress=[{"origin": "https://b.example.com"}, {"origin": "https://a.example.com", "credential": {"name": "k", "header": "H"}}],
    )
    body = response.json()
    assert body["registered_at"].startswith("2026-12-17T10:00:00")
    manifest = body["manifest"]
    assert manifest["schema"] == 1 and manifest["image"] == IMAGE
    assert [item["name"] for item in manifest["tools"]] == ["read", "write"]
    assert manifest["egress"] == [
        {"origin": "https://a.example.com", "credential": {"name": "k", "header": "H", "prefix": ""}},
        {"origin": "https://b.example.com", "credential": None},
    ]
    assert len(body["content_hash"]) == 64


def test_what_is_read_back_is_what_was_registered(client, session):
    registered = post(client, session, tools=[tool("read", "R", {"type": "object", "properties": {"a": {}}})]).json()
    read = client.get(url(), headers=session)
    assert read.status_code == 200
    assert read.json() == registered


def test_another_manifest_for_the_same_version_is_a_conflict_that_changes_nothing(client, session, engine):
    post(client, session)
    before = events(engine)
    response = post(client, session, command=["/other"])
    assert (response.status_code, error(response)["code"]) == (409, "version_conflict")
    assert events(engine) == before
    assert client.get(url(), headers=session).json()["manifest"]["command"] == ["/server/files", "stdio"]


def test_an_unknown_version_is_not_found(client, session):
    post(client, session)
    for extension, version in (("files", "2.0.0"), ("other", "1.0.0"), ("Files", "1.0.0"), ("files", "x y")):
        response = client.get(url(extension, version), headers=session)
        assert (response.status_code, error(response)["code"]) == (404, "unknown_version")


@pytest.mark.parametrize(
    ("changes", "code"),
    [
        ({"egress": [{"origin": "http://example.com"}]}, "invalid_origin"),
        ({"egress": [{"origin": "https://github.com:443"}]}, "invalid_origin"),
        ({"egress": [{"origin": "http://other.arr.svc.cluster.local:80"}]}, "origin_not_allowed"),
        ({"egress": [{"origin": "http://api.kagent.svc.cluster.local:8083"}]}, "origin_not_allowed"),
        ({"egress": [{"origin": "https://a.example.com"}, {"origin": "https://a.example.com"}]}, "duplicate_origin"),
        ({"env": {"KAGENT_TOKEN": "x"}}, "reserved_environment_variable"),
        ({"env": {"SSL_CERT_FILE": "/x"}}, "reserved_environment_variable"),
        ({"limits": {"timeout_seconds": 31, "max_response_bytes": 1}}, "limit_too_high"),
        ({"limits": {"timeout_seconds": 1, "max_response_bytes": 1048577}}, "limit_too_high"),
        ({"extension": "kompany"}, "reserved_extension_name"),
        ({"tools": [tool("a" * 42)]}, "exposed_name_too_long"),
        ({"tools": [tool("a"), tool("a")]}, "duplicate_tool"),
        ({"tools": [tool("a", "", {"type": "string"})]}, "invalid_input_schema"),
    ],
)
def test_a_manifest_the_catalog_refuses_is_a_422_with_its_code_and_writes_nothing(client, session, engine, changes, code):
    response = post(client, session, **changes)
    assert (response.status_code, error(response)["code"]) == (422, code)
    assert rows(engine, "SELECT count(*) FROM kompany.extension_version") == [(0,)]
    assert not [kind for kind, _ in events(engine) if kind.startswith("catalog")]


@pytest.mark.parametrize(
    "changes",
    [
        {"schema": 2},
        {"transport": "http"},
        {"unknown": 1},
        {"image": "registry.example/files:latest"},
        {"tools": [tool("a").model_dump() | {"effect": "write"}]},
        {"tools": [tool("a").model_dump() | {"audience": "core"}]},
        {"tools": []},
    ],
)
def test_a_manifest_that_is_not_of_the_form_is_an_invalid_request(client, session, changes):
    response = post(client, session, **changes)
    assert (response.status_code, error(response)["code"]) == (422, "invalid_request")


def test_a_key_called_document_does_not_turn_a_refusal_into_a_statute_error(client, session):
    response = client.post(EXTENSIONS, json=manifest_document() | {"document": 1}, headers=session)
    assert (response.status_code, error(response)["code"]) == (422, "invalid_request")


def test_a_body_over_the_cap_is_413(client, session):
    huge = {"type": "object", "default": "x" * MAX_REQUEST_BYTES}
    response = client.post(EXTENSIONS, content=json.dumps(manifest_document(tools=[tool("a", "", huge)])), headers=session)
    assert (response.status_code, error(response)["code"]) == (413, "request_too_large")


def test_the_limits_are_the_ones_of_the_installation(client, session):
    ok = post(client, session, limits={"timeout_seconds": 30, "max_response_bytes": 1048576})
    assert ok.status_code == 201


def register_many(client, session, names):
    for extension, version in names:
        assert post(client, session, extension=extension, version=version).status_code == 201


def test_the_versions_are_listed_in_pages_by_name_and_version(client, session):
    register_many(client, session, [("b", "1"), ("a", "2"), ("a", "10"), ("a", "1"), ("c", "1")])
    first = client.get(EXTENSIONS, params={"limit": 2}, headers=session).json()
    assert [(item["name"], item["version"]) for item in first["items"]] == [("a", "1"), ("a", "10")]
    assert first["next"] == "a/10"
    second = client.get(EXTENSIONS, params={"limit": 2, "after": first["next"]}, headers=session).json()
    assert [(item["name"], item["version"]) for item in second["items"]] == [("a", "2"), ("b", "1")]
    last = client.get(EXTENSIONS, params={"limit": 2, "after": second["next"]}, headers=session).json()
    assert [(item["name"], item["version"]) for item in last["items"]] == [("c", "1")]
    assert last["next"] is None
    assert set(first["items"][0]) == {"name", "version", "content_hash", "registered_at"}


def test_a_list_with_no_version_is_an_empty_page(client, session):
    assert client.get(EXTENSIONS, headers=session).json() == {"items": [], "next": None}


def test_a_page_that_ends_exactly_has_no_next(client, session):
    register_many(client, session, [("a", "1"), ("a", "2")])
    page = client.get(EXTENSIONS, params={"limit": 2}, headers=session).json()
    assert len(page["items"]) == 2 and page["next"] is None


@pytest.mark.parametrize("after", ["a", "a/", "/1", "A/1", "a/b/c", "a/ 1", "1/1", "a/.1", "a/1\n", "x" * 64 + "/1"])
def test_a_cursor_that_is_not_an_extension_and_a_version_is_an_invalid_request(client, session, after):
    response = client.get(EXTENSIONS, params={"after": after}, headers=session)
    assert (response.status_code, error(response)["code"]) == (422, "invalid_request")


@pytest.mark.parametrize("limit", ["0", "101", "-1", "x"])
def test_a_bad_page_size_is_an_invalid_request(client, session, limit):
    assert client.get(EXTENSIONS, params={"limit": limit}, headers=session).status_code == 422


def test_a_cursor_may_name_a_version_that_does_not_exist(client, session):
    register_many(client, session, [("a", "1"), ("c", "1")])
    page = client.get(EXTENSIONS, params={"after": "b/9"}, headers=session).json()
    assert [(item["name"], item["version"]) for item in page["items"]] == [("c", "1")]


ROUTES = [
    ("POST", EXTENSIONS, manifest_document()),
    ("GET", EXTENSIONS, None),
    ("GET", url(), None),
]


@pytest.mark.parametrize("method, route, body", ROUTES)
def test_every_route_needs_a_session(client, engine, method, route, body):
    response = client.request(method, route, json=body)
    assert (response.status_code, error(response)["code"]) == (401, "not_authenticated")
    assert rows(engine, "SELECT count(*) FROM kompany.extension_version") == [(0,)]


@pytest.mark.parametrize("method, route, body", ROUTES)
def test_every_route_refuses_whoever_is_not_the_owner(app, client, engine, method, route, body):
    app.dependency_overrides[authenticated] = lambda: Authenticated(
        Account(uuid4(), "Eve", "eve@example.test", "admin"), "token", False
    )
    response = client.request(method, route, json=body)
    assert (response.status_code, error(response)["code"]) == (403, "not_allowed")
    assert rows(engine, "SELECT count(*) FROM kompany.extension_version") == [(0,)]


def test_every_route_of_the_extensions_asks_for_the_owner():
    def dependencies(dependant):
        for sub in dependant.dependencies:
            yield sub.call
            yield from dependencies(sub)

    routes = [route for route in router.routes if route.path.startswith(EXTENSIONS)]
    assert len(routes) == 3
    assert all(owner_dependency in set(dependencies(route.dependant)) for route in routes)
