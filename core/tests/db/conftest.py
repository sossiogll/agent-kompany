import os
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from support import NOW
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, insert, text

from kompany.api import create_app
from kompany.api.deps import current_time
from kompany.catalog import ToolDeclaration, register_version
from kompany.config import ApiSettings
from kompany.org import create_organization
from kompany.storage.migrate import upgrade
from kompany.storage.tables import account


@pytest.fixture(scope="session")
def database_url() -> str:
    url = os.environ.get("KOMPANY_TEST_DATABASE_URL")
    if not url:
        pytest.fail("KOMPANY_TEST_DATABASE_URL is not set: database tests need a disposable Postgres")
    return url


@pytest.fixture
def empty_engine(database_url):
    """A database without the kompany schema."""
    engine = create_engine(database_url)
    with engine.begin() as connection:
        connection.execute(text("DROP SCHEMA IF EXISTS kompany CASCADE"))
    yield engine
    engine.dispose()


@pytest.fixture
def engine(empty_engine):
    """A database whose schema is built by the migrations, never by create_all."""
    upgrade(empty_engine)
    return empty_engine


class Clock:
    """The time the API sees, moved by the tests."""

    def __init__(self) -> None:
        self.now = datetime(2026, 12, 17, 10, 0, tzinfo=UTC)

    def advance(self, delta: timedelta) -> None:
        self.now += delta


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def app(engine, clock):
    settings = ApiSettings(
        database_url="postgresql+psycopg://unused",
        listen_host="127.0.0.1",
        listen_port=8080,
        allowed_hosts=("testserver",),
    )
    application = create_app(settings, engine)
    application.dependency_overrides[current_time] = lambda: clock.now
    return application


@pytest.fixture
def client(app):
    # https, because the session cookie is Secure and the client would not send it back over http.
    return TestClient(app, base_url="https://testserver")


def tool(name: str, *parameters: str) -> ToolDeclaration:
    return ToolDeclaration(name, "", {"type": "object", "properties": {parameter: {} for parameter in parameters}})


@pytest.fixture
def catalog(engine):
    with engine.begin() as connection:
        register_version(
            connection,
            "github",
            "1.2.0",
            [
                tool("get_issue", "repository", "number"),
                tool("count_open_issues", "repository"),
                tool("create_pull_request", "repository", "title"),
            ],
            NOW,
        )
        register_version(connection, "files", "1.0.0", [tool("read", "path"), tool("write", "path")], NOW)


@pytest.fixture
def owner(engine) -> UUID:
    owner_id = uuid4()
    with engine.begin() as connection:
        connection.execute(
            insert(account).values(
                id=owner_id, name="Owner", email="owner@example.com", password_hash="x", role="owner", created_at=NOW
            )
        )
    return owner_id


@pytest.fixture
def org(engine, catalog) -> UUID:
    with engine.begin() as connection:
        return create_organization(connection, "Acme", NOW)
