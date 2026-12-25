import signal

import pytest
from sqlalchemy import text

from kompany.cli import KAGENT_REQUEST_TIMEOUT, main
from kompany.kagent import KagentError, KagentErrorCode

pytestmark = pytest.mark.db

KAGENT_VARIABLES = {
    "KOMPANY_SUBSTRATE_NAMESPACE": "substrate",
    "KOMPANY_NAMESPACE": "kompany",
    "KOMPANY_EXTENSION_MAX_TIMEOUT": "30",
    "KOMPANY_EXTENSION_MAX_RESPONSE_BYTES": "1048576",
    "KOMPANY_KAGENT_GRPC_ADDRESS": "kagent.example:8083",
    "KOMPANY_KAGENT_GRPC_TIMEOUT": "7",
    "KOMPANY_KAGENT_WORKER_POOL": "pool",
    "KOMPANY_KAGENT_SNAPSHOT_LOCATION": "s3://snapshots/kompany",
    "KOMPANY_KAGENT_NAMESPACE": "agents",
    "KOMPANY_KAGENT_HARNESS": "claude",
    "KOMPANY_KAGENT_MCP_SERVER": "core-mcp",
    "KOMPANY_KUBERNETES_API_URL": "https://k8s.example:6443",
    "KOMPANY_KUBERNETES_TOKEN_FILE": "/var/run/token",
    "KOMPANY_KUBERNETES_CA_FILE": "/var/run/ca.crt",
    "KOMPANY_KAGENT_READY_TIMEOUT": "120",
}


def environ(database_url, **changes):
    return {"KOMPANY_DATABASE_URL": database_url, **KAGENT_VARIABLES} | changes


worker_door: list[tuple] = []


class Closed:
    """Stands in for `HttpKagent`: remembers how it was built and whether it was closed."""

    built: list["Closed"] = []

    def __init__(self, *arguments) -> None:
        self.arguments = arguments
        self.closed = False
        self.built.append(self)

    def __enter__(self):
        return self

    def __exit__(self, *exc_info) -> None:
        self.closed = True


class ClosedSandboxes(Closed):
    """Stands in for `GrpcSandboxes` in the same way."""

    built: list["ClosedSandboxes"] = []


@pytest.fixture
def worker(monkeypatch):
    """Stands in for the loop, which would not return, and records what it was given."""
    Closed.built = []
    ClosedSandboxes.built = []
    calls = []
    asked = worker_door
    asked.clear()
    monkeypatch.setattr("kompany.cli.HttpKagent", Closed)
    monkeypatch.setattr("kompany.cli.GrpcSandboxes", ClosedSandboxes)
    monkeypatch.setattr("kompany.cli.run", lambda *arguments: calls.append(arguments))
    monkeypatch.setattr("kompany.cli.require_closed", lambda *arguments: asked.append(arguments))
    return calls


@pytest.mark.parametrize("missing", sorted(KAGENT_VARIABLES))
def test_runs_without_a_kagent_variable_exits_with_2_naming_it(missing, database_url, capsys):
    variables = {name: value for name, value in environ(database_url).items() if name != missing}
    assert main(["runs"], variables) == 2
    assert missing in capsys.readouterr().err


def test_runs_without_a_database_exits_with_2(capsys):
    assert main(["runs"], KAGENT_VARIABLES) == 2
    assert "KOMPANY_DATABASE_URL" in capsys.readouterr().err


def test_runs_migrates_and_starts_the_loop_with_the_kagent_of_the_settings(empty_engine, database_url, worker):
    assert main(["runs"], environ(database_url)) == 0
    with empty_engine.connect() as connection:
        assert connection.execute(text("SELECT version_num FROM kompany.alembic_version")).scalar_one() == "0012"
    ((engine, kagent, sandboxes, settings, door, stop),) = worker
    assert (settings.namespace, settings.ready_timeout) == ("agents", 120)
    door()
    assert worker_door == [("kagent.example:8083", 7), ("kagent.example:8083", 7)]
    (built,) = Closed.built
    assert kagent is built and built.closed
    assert built.arguments == (
        "https://k8s.example:6443", "agents", "/var/run/token", "/var/run/ca.crt", KAGENT_REQUEST_TIMEOUT
    )
    (opened,) = ClosedSandboxes.built
    assert sandboxes is opened and opened.closed
    assert opened.arguments == ("kagent.example:8083", "agents", 7)
    assert not stop.is_set()


@pytest.mark.parametrize("number", [signal.SIGTERM, signal.SIGINT])
def test_a_signal_asks_the_loop_to_stop_and_the_handlers_come_back(database_url, worker, monkeypatch, number):
    before = signal.getsignal(number)

    def signalled(*arguments):
        signal.getsignal(number)(number, None)
        worker.append(arguments)

    monkeypatch.setattr("kompany.cli.run", signalled)
    assert main(["runs"], environ(database_url)) == 0
    ((_, _, _, _, _, stop),) = worker
    assert stop.is_set()
    assert signal.getsignal(number) is before


def test_the_connection_pool_and_kagent_are_released_when_the_loop_fails(database_url, worker, monkeypatch):
    def failing(*arguments):
        raise RuntimeError("boom")

    monkeypatch.setattr("kompany.cli.run", failing)
    with pytest.raises(RuntimeError):
        main(["runs"], environ(database_url))
    assert Closed.built[0].closed and ClosedSandboxes.built[0].closed
    assert signal.getsignal(signal.SIGTERM) is not None


@pytest.mark.parametrize("code", [KagentErrorCode.OPEN, KagentErrorCode.UNREACHABLE])
def test_runs_does_not_start_when_kagent_is_not_proved_closed_and_the_database_is_untouched(
    empty_engine, database_url, worker, monkeypatch, capsys, code
):
    def failing(*arguments):
        raise KagentError(code, "kagent answered ABORTED")

    monkeypatch.setattr("kompany.cli.require_closed", failing)
    assert main(["runs"], environ(database_url)) == 1
    assert capsys.readouterr().err == f"kompany: {code}: kagent answered ABORTED\n"
    assert worker == [] and Closed.built == [] and ClosedSandboxes.built == []
    with empty_engine.connect() as connection:
        assert connection.execute(text("SELECT to_regnamespace('kompany')")).scalar_one() is None
