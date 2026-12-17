import os

import pytest
from sqlalchemy import create_engine, text

from kompany.storage.migrate import upgrade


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
