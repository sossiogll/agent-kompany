import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from threading import Barrier

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from kompany.catalog import CatalogError, ErrorCode, ToolDeclaration, get_version, register_version
from kompany.ledger import Valid, verify

pytestmark = pytest.mark.db

NOW = datetime(2026, 12, 17, 10, 0, tzinfo=UTC)
READ_SCHEMA = {
    "type": "object",
    "properties": {"path": {"type": "string", "description": "è"}, "depth": {"type": "integer", "default": 2}},
    "required": ["path"],
}
READ = ToolDeclaration("read", "Reads a file", READ_SCHEMA)
WRITE = ToolDeclaration("write", "Writes a file", {"type": "object", "properties": {"path": {}, "data": {}}})
PING = ToolDeclaration("ping", "", {"type": "object"})


def register(engine, tools, version="1.0.0", extension="files"):
    with engine.begin() as connection:
        return register_version(connection, extension, version, tools, NOW)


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
    for other in ([READ, WRITE], [ToolDeclaration("read", "Changed", READ_SCHEMA)], [ToolDeclaration("read", "Reads a file", {"type": "object"})]):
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
        ("Files", "1", [READ], ErrorCode.INVALID_EXTENSION_NAME),
        ("kompany", "1", [READ], ErrorCode.RESERVED_EXTENSION_NAME),
        ("files", "", [READ], ErrorCode.INVALID_VERSION),
        ("files", "1", [], ErrorCode.NO_TOOLS),
        ("files", "1", [READ, READ], ErrorCode.DUPLICATE_TOOL),
        ("files", "1", [READ, ToolDeclaration("bad", "", {"type": "string"})], ErrorCode.INVALID_INPUT_SCHEMA),
        (
            "files",
            "1",
            [READ, ToolDeclaration("bad", "", {"type": "object", "properties": {"a": {"type": "bogus"}}})],
            ErrorCode.INVALID_INPUT_SCHEMA,
        ),
        ("files", "1", [READ, ToolDeclaration("a" * 42, "", {"type": "object"})], ErrorCode.EXPOSED_NAME_TOO_LONG),
        ("a" * 40, "1", [ToolDeclaration("b" * 7, "", {"type": "object"})], ErrorCode.EXPOSED_NAME_TOO_LONG),
    ],
)
def test_a_refused_declaration_writes_nothing(engine, extension, version, tools, code):
    with pytest.raises(CatalogError) as error:
        register(engine, tools, version=version, extension=extension)
    assert error.value.code == code
    assert counts(engine) == {"extension_version": 0, "catalog_tool": 0, "catalog_tool_parameter": 0, "event": 0}


def test_an_exposed_name_of_the_limit_is_accepted_and_one_more_character_is_not(engine):
    assert register(engine, [ToolDeclaration("a" * 41, "", {"type": "object"})]).created is True
    with pytest.raises(CatalogError) as error:
        register(engine, [ToolDeclaration("a" * 42, "", {"type": "object"})], version="2.0.0")
    assert error.value.code == ErrorCode.EXPOSED_NAME_TOO_LONG


def test_the_database_accepts_an_exposed_name_of_the_limit_and_refuses_one_more_character(engine):
    register(engine, [READ])
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO kompany.catalog_tool VALUES ('files', '1.0.0', repeat('a', 41), '', '{}')"))
    with engine.connect() as connection:
        with pytest.raises(DBAPIError, match="catalog_tool_exposed_name_length"):
            connection.execute(text("INSERT INTO kompany.catalog_tool VALUES ('files', '1.0.0', repeat('a', 42), '', '{}')"))


def test_a_naive_time_is_refused(engine):
    with engine.begin() as connection:
        with pytest.raises(ValueError):
            register_version(connection, "files", "1", [READ], datetime(2026, 12, 17))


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
        register_version(connection, "files", "1.0.0", [READ], NOW)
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
        "INSERT INTO kompany.extension_version VALUES ('Bad', '1', repeat('a', 64), now())",
        "INSERT INTO kompany.extension_version VALUES ('ok', '.1', repeat('a', 64), now())",
        "INSERT INTO kompany.extension_version VALUES ('ok', '1', 'short', now())",
        "INSERT INTO kompany.catalog_tool VALUES ('files', '1.0.0', 'a.b', '', '{}')",
        "INSERT INTO kompany.catalog_tool VALUES ('files', '1.0.0', 'ok', repeat('x', 4097), '{}')",
        "INSERT INTO kompany.catalog_tool VALUES ('files', '1.0.0', 'ok', '', '[]')",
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
                    return register_version(connection, "files", "1.0.0", tools, NOW)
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
    declarations = [[ToolDeclaration("read", f"variant {n}", READ_SCHEMA)] for n in range(THREADS)]
    results = _race(engine, declarations)
    winners = [result for result in results if not isinstance(result, CatalogError)]
    assert len(winners) == 1 and winners[0].created is True
    assert [result.code for result in results if isinstance(result, CatalogError)] == [ErrorCode.VERSION_CONFLICT] * (THREADS - 1)
    with engine.connect() as connection:
        assert get_version(connection, "files", "1.0.0") == winners[0].version
    assert counts(engine) == {"extension_version": 1, "catalog_tool": 1, "catalog_tool_parameter": 2, "event": 1}
