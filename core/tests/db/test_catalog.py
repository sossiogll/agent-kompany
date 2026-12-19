import json
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from threading import Barrier

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from support_manifest import NOW, SETTINGS, manifest, tool

from kompany.catalog import (
    CatalogError,
    ErrorCode,
    canonical_manifest,
    get_version,
    list_versions,
    overviews,
    register_version,
)
from kompany.catalog.validation import manifest_hash
from kompany.ledger import Valid, verify

pytestmark = pytest.mark.db

READ_SCHEMA = {
    "type": "object",
    "properties": {"path": {"type": "string", "description": "è"}, "depth": {"type": "integer", "default": 2}},
    "required": ["path"],
}
READ = tool("read", "Reads a file", READ_SCHEMA)
WRITE = tool("write", "Writes a file", {"type": "object", "properties": {"path": {}, "data": {}}})
PING = tool("ping", "", {"type": "object"})


def register(engine, tools, version="1.0.0", extension="files", **changes):
    with engine.begin() as connection:
        return register_version(connection, manifest(extension, version, tools, **changes), SETTINGS, NOW)


def counts(engine) -> dict[str, int]:
    with engine.connect() as connection:
        return {
            table: connection.execute(text(f"SELECT count(*) FROM kompany.{table}")).scalar_one()
            for table in ("extension_version", "catalog_tool", "catalog_tool_parameter", "event")
        }


def test_register_then_get_returns_the_same_content(engine):
    registered = register(engine, [WRITE, READ, PING])
    assert registered.created is True
    with engine.connect() as connection:
        stored = get_version(connection, "files", "1.0.0")
    assert stored == registered.version
    assert stored.registered_at == NOW
    assert [tool.name for tool in stored.tools] == ["ping", "read", "write"]
    read = stored.tools[1]
    assert read.input_schema == READ_SCHEMA
    assert read.description == "Reads a file"
    assert read.parameters == ("depth", "path")
    assert stored.tools[0].parameters == ()
    assert stored.tools[2].parameters == ("data", "path")
    assert counts(engine) == {"extension_version": 1, "catalog_tool": 3, "catalog_tool_parameter": 4, "event": 1}


def test_the_same_content_again_is_recognized_and_not_logged_twice(engine):
    first = register(engine, [READ, WRITE])
    second = register(engine, [WRITE, READ])
    assert second.created is False
    assert second.version == first.version
    assert counts(engine)["event"] == 1


def test_other_content_for_the_same_version_is_a_conflict(engine):
    first = register(engine, [READ])
    for other in ([READ, WRITE], [tool("read", "Changed", READ_SCHEMA)], [tool("read", "Reads a file", {"type": "object"})]):
        with pytest.raises(CatalogError) as error:
            register(engine, other)
        assert error.value.code == ErrorCode.VERSION_CONFLICT
    with engine.connect() as connection:
        assert get_version(connection, "files", "1.0.0") == first.version
    assert counts(engine) == {"extension_version": 1, "catalog_tool": 1, "catalog_tool_parameter": 2, "event": 1}


def test_other_versions_and_extensions_are_independent(engine):
    register(engine, [READ])
    assert register(engine, [WRITE], version="1.1.0").created is True
    assert register(engine, [WRITE], extension="other").created is True
    assert counts(engine)["extension_version"] == 3


@pytest.mark.parametrize(
    ("extension", "version", "tools", "code"),
    [
        ("kompany", "1", [READ], ErrorCode.RESERVED_EXTENSION_NAME),
        ("files", "1", [READ, READ], ErrorCode.DUPLICATE_TOOL),
        ("files", "1", [READ, tool("bad", "", {"type": "string"})], ErrorCode.INVALID_INPUT_SCHEMA),
        (
            "files",
            "1",
            [READ, tool("bad", "", {"type": "object", "properties": {"a": {"type": "bogus"}}})],
            ErrorCode.INVALID_INPUT_SCHEMA,
        ),
        ("files", "1", [READ, tool("a" * 42, "", {"type": "object"})], ErrorCode.EXPOSED_NAME_TOO_LONG),
        ("a" * 40, "1", [tool("b" * 7, "", {"type": "object"})], ErrorCode.EXPOSED_NAME_TOO_LONG),
    ],
)
def test_a_refused_declaration_writes_nothing(engine, extension, version, tools, code):
    with pytest.raises(CatalogError) as error:
        register(engine, tools, version=version, extension=extension)
    assert error.value.code == code
    assert counts(engine) == {"extension_version": 0, "catalog_tool": 0, "catalog_tool_parameter": 0, "event": 0}


def test_an_exposed_name_of_the_limit_is_accepted_and_one_more_character_is_not(engine):
    assert register(engine, [tool("a" * 41, "", {"type": "object"})]).created is True
    with pytest.raises(CatalogError) as error:
        register(engine, [tool("a" * 42, "", {"type": "object"})], version="2.0.0")
    assert error.value.code == ErrorCode.EXPOSED_NAME_TOO_LONG


def test_the_database_accepts_an_exposed_name_of_the_limit_and_refuses_one_more_character(engine):
    register(engine, [READ])
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO kompany.catalog_tool VALUES ('files', '1.0.0', repeat('a', 41), '', '{}', 'read', 'agent')"))
    with engine.connect() as connection:
        with pytest.raises(DBAPIError, match="catalog_tool_exposed_name_length"):
            connection.execute(text("INSERT INTO kompany.catalog_tool VALUES ('files', '1.0.0', repeat('a', 42), '', '{}', 'read', 'agent')"))


def test_a_naive_time_is_refused(engine):
    with engine.begin() as connection:
        with pytest.raises(ValueError):
            register_version(connection, manifest("files", "1", [READ]), SETTINGS, datetime(2026, 12, 17))


def test_unknown_version(engine):
    register(engine, [READ])
    with engine.connect() as connection:
        for extension, version in (("files", "2.0.0"), ("other", "1.0.0")):
            with pytest.raises(CatalogError) as error:
                get_version(connection, extension, version)
            assert error.value.code == ErrorCode.UNKNOWN_VERSION


def test_a_rolled_back_registration_leaves_no_trace(engine):
    with engine.connect() as connection:
        transaction = connection.begin()
        register_version(connection, manifest("files", "1.0.0", [READ]), SETTINGS, NOW)
        transaction.rollback()
    assert counts(engine) == {"extension_version": 0, "catalog_tool": 0, "catalog_tool_parameter": 0, "event": 0}
    assert register(engine, [WRITE]).created is True


def test_the_ledger_entry_holds_only_the_extension_the_version_and_the_hash(engine):
    registered = register(engine, [READ])
    with engine.connect() as connection:
        kind, data = connection.execute(text("SELECT kind, data FROM kompany.event")).one()
        assert verify(connection) == Valid(1)
    assert kind == "catalog.version_registered"
    assert json.loads(data) == {"extension": "files", "version": "1.0.0", "content_hash": registered.version.content_hash}


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE kompany.extension_version SET registered_at = now()",
        "UPDATE kompany.extension_version SET content_hash = content_hash",
        "UPDATE kompany.catalog_tool SET description = 'changed'",
        "UPDATE kompany.catalog_tool SET input_schema = '{}'::jsonb",
        "UPDATE kompany.catalog_tool_parameter SET name = 'other'",
    ],
)
def test_a_registered_version_cannot_be_updated(engine, statement):
    register(engine, [READ])
    with engine.connect() as connection:
        with pytest.raises(DBAPIError, match="immutable"):
            connection.execute(text(statement))


def test_deleting_a_version_removes_its_tools_and_parameters(engine):
    register(engine, [READ])
    register(engine, [WRITE], version="2.0.0")
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM kompany.extension_version WHERE version = '1.0.0'"))
    assert counts(engine) == {"extension_version": 1, "catalog_tool": 1, "catalog_tool_parameter": 2, "event": 2}


@pytest.mark.parametrize(
    "statement",
    [
        "INSERT INTO kompany.extension_version VALUES ('Bad', '1', repeat('a', 64), now(), 1, '{}')",
        "INSERT INTO kompany.extension_version VALUES ('ok', '.1', repeat('a', 64), now(), 1, '{}')",
        "INSERT INTO kompany.extension_version VALUES ('ok', '1', 'short', now(), 1, '{}')",
        "INSERT INTO kompany.catalog_tool VALUES ('files', '1.0.0', 'a.b', '', '{}', 'read', 'agent')",
        "INSERT INTO kompany.catalog_tool VALUES ('files', '1.0.0', 'ok', repeat('x', 4097), '{}', 'read', 'agent')",
        "INSERT INTO kompany.catalog_tool VALUES ('files', '1.0.0', 'ok', '', '[]', 'read', 'agent')",
        "INSERT INTO kompany.catalog_tool_parameter VALUES ('files', '1.0.0', 'read', '')",
        "INSERT INTO kompany.catalog_tool_parameter VALUES ('files', '1.0.0', 'unknown', 'p')",
    ],
)
def test_the_database_refuses_what_the_rules_refuse(engine, statement):
    register(engine, [READ])
    with engine.connect() as connection:
        with pytest.raises(DBAPIError):
            connection.execute(text(statement))


THREADS = 8


def _race(engine, declarations):
    start = Barrier(THREADS)

    def worker(tools):
        with engine.connect() as connection:
            start.wait()
            try:
                with connection.begin():
                    return register_version(connection, manifest("files", "1.0.0", tools), SETTINGS, NOW)
            except CatalogError as error:
                return error

    with ThreadPoolExecutor(max_workers=THREADS) as pool:
        return [future.result() for future in [pool.submit(worker, tools) for tools in declarations]]


def test_concurrent_registrations_of_the_same_content_create_it_once(engine):
    orders = [[READ, WRITE, PING] if n % 2 else [PING, WRITE, READ] for n in range(THREADS)]
    results = _race(engine, orders)
    assert all(not isinstance(result, CatalogError) for result in results)
    assert sorted(result.created for result in results) == [False] * (THREADS - 1) + [True]
    assert len({result.version.content_hash for result in results}) == 1
    assert counts(engine) == {"extension_version": 1, "catalog_tool": 3, "catalog_tool_parameter": 4, "event": 1}


def test_concurrent_registrations_of_different_content_let_one_win(engine):
    declarations = [[tool("read", f"variant {n}", READ_SCHEMA)] for n in range(THREADS)]
    results = _race(engine, declarations)
    winners = [result for result in results if not isinstance(result, CatalogError)]
    assert len(winners) == 1 and winners[0].created is True
    assert [result.code for result in results if isinstance(result, CatalogError)] == [ErrorCode.VERSION_CONFLICT] * (THREADS - 1)
    with engine.connect() as connection:
        assert get_version(connection, "files", "1.0.0") == winners[0].version
    assert counts(engine) == {"extension_version": 1, "catalog_tool": 1, "catalog_tool_parameter": 2, "event": 1}


@pytest.mark.parametrize(
    ("statement", "constraint"),
    [
        ("INSERT INTO kompany.extension_version VALUES ('ok', '1', repeat('a', 64), now(), 2, '{}')", "manifest_schema_check"),
        ("INSERT INTO kompany.extension_version VALUES ('ok', '1', repeat('a', 64), now(), 1, '[]')", "runtime_check"),
        ("INSERT INTO kompany.catalog_tool VALUES ('files', '1.0.0', 'ok', '', '{}', 'write', 'agent')", "effect_check"),
        ("INSERT INTO kompany.catalog_tool VALUES ('files', '1.0.0', 'ok', '', '{}', 'read', 'core')", "audience_check"),
    ],
)
def test_the_database_refuses_a_schema_an_effect_and_an_audience_the_core_does_not_know(engine, statement, constraint):
    register(engine, [READ])
    with engine.connect() as connection:
        with pytest.raises(DBAPIError, match=constraint):
            connection.execute(text(statement))


@pytest.mark.parametrize("column", ["manifest_schema", "runtime"])
def test_a_version_cannot_be_written_without_its_manifest(engine, column):
    values = {"extension": "'ok'", "version": "'1'", "content_hash": "repeat('a', 64)", "registered_at": "now()"}
    values |= {"manifest_schema": "1", "runtime": "'{}'"}
    del values[column]
    with engine.connect() as connection:
        with pytest.raises(DBAPIError, match="not-null"):
            connection.execute(text(f"INSERT INTO kompany.extension_version ({', '.join(values)}) VALUES ({', '.join(values.values())})"))


def test_the_manifest_read_back_is_the_one_registered_and_has_the_same_hash(engine):
    registered = register(engine, [WRITE, READ], egress=[
        {"origin": "https://b.example.com", "credential": {"name": "key", "header": "X-Key", "prefix": "Token "}},
        {"origin": "https://a.example.com"},
    ])
    with engine.connect() as connection:
        stored = get_version(connection, "files", "1.0.0")
    first = canonical_manifest("files", "1.0.0", registered.version.manifest_schema, registered.version.runtime, registered.version.tools)
    again = canonical_manifest("files", "1.0.0", stored.manifest_schema, stored.runtime, stored.tools)
    assert again == first
    assert manifest_hash(again) == stored.content_hash == registered.version.content_hash
    assert [egress["origin"] for egress in again["egress"]] == ["https://a.example.com", "https://b.example.com"]
    assert again["egress"][0] == {"origin": "https://a.example.com", "credential": None}
    assert again["egress"][1]["credential"] == {"name": "key", "header": "X-Key", "prefix": "Token "}
    assert [tool["name"] for tool in again["tools"]] == ["read", "write"]
    assert {tool["effect"] for tool in again["tools"]} == {"read"}


def test_a_manifest_that_differs_in_any_field_is_another_content_for_the_same_version(engine):
    register(engine, [READ])
    for changes in (
        {"command": ["/server/files", "other"]},
        {"env": {}},
        {"limits": {"timeout_seconds": 21, "max_response_bytes": 262144}},
        {"egress": []},
        {"image": "registry.example/files@sha256:" + "b" * 64},
    ):
        with pytest.raises(CatalogError) as error:
            register(engine, [READ], **changes)
        assert error.value.code == ErrorCode.VERSION_CONFLICT


def test_the_order_of_the_egress_does_not_make_another_content(engine):
    egress = [{"origin": "https://a.example.com"}, {"origin": "https://b.example.com"}]
    register(engine, [READ], egress=egress)
    assert register(engine, [READ], egress=egress[::-1]).created is False


def test_a_refused_manifest_writes_nothing(engine):
    with pytest.raises(CatalogError):
        register(engine, [READ], egress=[{"origin": "http://example.com"}])
    assert counts(engine) == {"extension_version": 0, "catalog_tool": 0, "catalog_tool_parameter": 0, "event": 0}


def test_versions_are_listed_in_byte_order_and_paged(engine):
    for extension, version in (("b", "1"), ("a", "2"), ("a", "10"), ("a", "1"), ("a", "B"), ("a", "a")):
        register(engine, [READ], version=version, extension=extension)
    with engine.connect() as connection:
        everything = [(item.extension, item.version) for item in list_versions(connection, None, 10)]
        page = list_versions(connection, ("a", "10"), 2)
    assert everything == [("a", "1"), ("a", "10"), ("a", "2"), ("a", "B"), ("a", "a"), ("b", "1")]
    assert [(item.extension, item.version) for item in page] == [("a", "2"), ("a", "B")]
    assert page[0].content_hash and page[0].registered_at == NOW


def test_the_overview_of_a_version_has_its_origins_credentials_and_tools(engine):
    register(
        engine,
        [WRITE, READ],
        egress=[
            {"origin": "https://b.example.com", "credential": {"name": "key", "header": "X-Key"}},
            {"origin": "https://a.example.com"},
        ],
    )
    register(engine, [PING], version="2.0.0", egress=[])
    with engine.connect() as connection:
        found = overviews(connection, [("files", "1.0.0"), ("files", "2.0.0")])
        assert overviews(connection, []) == {}
    first, second = found[("files", "1.0.0")], found[("files", "2.0.0")]
    assert [(origin.origin, origin.credential) for origin in first.origins] == [
        ("https://a.example.com", None),
        ("https://b.example.com", "key"),
    ]
    assert [(tool.name, tool.effect) for tool in first.tools] == [("read", "read"), ("write", "read")]
    assert second.origins == () and [tool.name for tool in second.tools] == ["ping"]
