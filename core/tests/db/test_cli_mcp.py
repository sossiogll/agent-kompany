import logging

import pytest
from sqlalchemy import text

from kompany.cli import MCP_CONCURRENCY, main
from kompany.kagent import KagentError, KagentErrorCode
from kompany.mcp import NoExecutor

pytestmark = pytest.mark.db

MCP_VARIABLES = {
    "KOMPANY_MCP_LISTEN": "127.0.0.1:8081",
    "KOMPANY_IDP_ISSUER": "https://idp.example",
    "KOMPANY_IDP_JWKS_URL": "https://idp.example/jwks",
    "KOMPANY_IDP_CA_FILE": "/etc/idp-ca.crt",
    "KOMPANY_MCP_AUDIENCE": "kompany-core",
    "KOMPANY_KAGENT_GRPC_ADDRESS": "kagent.example:8083",
    "KOMPANY_KAGENT_GRPC_TIMEOUT": "7",
    "KOMPANY_KAGENT_NAMESPACE": "agents",
}


def environ(database_url, **changes):
    return {"KOMPANY_DATABASE_URL": database_url, **MCP_VARIABLES} | changes


asked: list[tuple] = []


class Closed:
    """Stands in for `GrpcAgentIdentities`: remembers how it was built and whether it was closed."""

    built: list["Closed"] = []

    def __init__(self, *arguments) -> None:
        self.arguments = arguments
        self.closed = False
        self.built.append(self)

    def __enter__(self):
        return self

    def __exit__(self, *exc_info) -> None:
        self.closed = True


@pytest.fixture
def served(monkeypatch):
    """Stands in for uvicorn, which would not return, and records what it was asked to serve."""
    Closed.built = []
    runs = []
    asked.clear()
    monkeypatch.setattr("kompany.cli.GrpcAgentIdentities", Closed)
    monkeypatch.setattr("kompany.cli.uvicorn.run", lambda app, **options: runs.append((app, options)))
    monkeypatch.setattr("kompany.cli.require_closed", lambda *arguments: asked.append(arguments))
    return runs


@pytest.mark.parametrize("missing", sorted(MCP_VARIABLES))
def test_mcp_without_a_variable_exits_with_2_naming_it(missing, database_url, capsys):
    variables = {name: value for name, value in environ(database_url).items() if name != missing}
    assert main(["mcp"], variables) == 2
    assert missing in capsys.readouterr().err


def test_mcp_without_a_database_exits_with_2(capsys):
    assert main(["mcp"], MCP_VARIABLES) == 2
    assert "KOMPANY_DATABASE_URL" in capsys.readouterr().err


def test_an_invalid_value_exits_with_2_and_is_not_echoed(database_url, capsys):
    assert main(["mcp"], environ(database_url, KOMPANY_IDP_ISSUER="http://idp-secret.example")) == 2
    error = capsys.readouterr().err
    assert "KOMPANY_IDP_ISSUER" in error and "idp-secret" not in error


def test_mcp_migrates_and_serves_with_uvicorn_as_declared(empty_engine, database_url, served):
    assert main(["mcp"], environ(database_url)) == 0
    with empty_engine.connect() as connection:
        assert connection.execute(text("SELECT version_num FROM kompany.alembic_version")).scalar_one() == "0010"
    ((app, options),) = served
    assert options == {
        "host": "127.0.0.1",
        "port": 8081,
        "proxy_headers": False,
        "access_log": False,
        "limit_concurrency": MCP_CONCURRENCY,
    }
    (built,) = Closed.built
    assert built.arguments == ("kagent.example:8083", 7)
    assert built.closed
    assert asked == [("kagent.example:8083", 7)]


def test_the_sdk_logger_is_quiet_about_each_request(database_url, served):
    main(["mcp"], environ(database_url))
    assert logging.getLogger("mcp").level == logging.WARNING


def test_the_application_served_runs_nothing_without_an_extension(database_url, served):
    main(["mcp"], environ(database_url))
    ((app, _),) = served
    assert isinstance(app._executor, NoExecutor)


def test_kagent_is_released_when_the_server_fails(database_url, served, monkeypatch):
    def failing(app, **options):
        raise RuntimeError("boom")

    monkeypatch.setattr("kompany.cli.uvicorn.run", failing)
    with pytest.raises(RuntimeError):
        main(["mcp"], environ(database_url))
    assert Closed.built[0].closed


@pytest.mark.parametrize("code", [KagentErrorCode.OPEN, KagentErrorCode.UNREACHABLE])
def test_mcp_does_not_start_when_kagent_is_not_proved_closed_and_the_database_is_untouched(
    empty_engine, database_url, served, monkeypatch, capsys, code
):
    def failing(*arguments):
        raise KagentError(code, "kagent answered ABORTED")

    monkeypatch.setattr("kompany.cli.require_closed", failing)
    assert main(["mcp"], environ(database_url)) == 1
    assert capsys.readouterr().err == f"kompany: {code}: kagent answered ABORTED\n"
    assert served == [] and Closed.built == []
    with empty_engine.connect() as connection:
        assert connection.execute(text("SELECT to_regnamespace('kompany')")).scalar_one() is None
