import pytest
from sqlalchemy import text

from kompany.access import create_owner
from kompany.access.tokens import hash_secret
from kompany.cli import main

pytestmark = pytest.mark.db


@pytest.fixture
def served(monkeypatch):
    """Stands in for uvicorn, which would not return."""
    calls = []
    monkeypatch.setattr("kompany.cli.uvicorn.run", lambda app, **options: calls.append(options))
    return calls


def _environ(database_url):
    return {
        "KOMPANY_DATABASE_URL": database_url,
        "KOMPANY_API_LISTEN": "127.0.0.1:9000",
        "KOMPANY_ALLOWED_HOSTS": "kompany.example",
        "KOMPANY_KAGENT_NAMESPACE": "kagent",
        "KOMPANY_SUBSTRATE_NAMESPACE": "substrate",
        "KOMPANY_NAMESPACE": "kompany",
        "KOMPANY_EXTENSION_MAX_TIMEOUT": "30",
        "KOMPANY_EXTENSION_MAX_RESPONSE_BYTES": "1048576",
    }


def test_api_migrates_prints_the_setup_code_once_and_stores_only_its_hash(empty_engine, database_url, served, capsys):
    assert main(["api"], _environ(database_url)) == 0
    captured = capsys.readouterr()
    code = captured.err.strip().removeprefix("Create the owner: POST /api/v1/setup with code ")
    assert captured.err.count(code) == 1 and code not in captured.out
    with empty_engine.connect() as connection:
        stored = connection.execute(text("SELECT code_hash FROM kompany.setup_code")).scalars().all()
    assert stored == [hash_secret(code)]
    assert served == [{"host": "127.0.0.1", "port": 9000, "proxy_headers": False, "access_log": False}]


def test_each_start_without_an_owner_adds_a_valid_code(empty_engine, database_url, served):
    main(["api"], _environ(database_url))
    main(["api"], _environ(database_url))
    with empty_engine.connect() as connection:
        assert connection.execute(text("SELECT count(*) FROM kompany.setup_code")).scalar_one() == 2


def test_api_prints_nothing_once_the_owner_exists(empty_engine, database_url, served, capsys):
    main(["api"], _environ(database_url))
    code = capsys.readouterr().err.strip().rsplit(" ", 1)[1]
    with empty_engine.begin() as connection:
        create_owner(connection, code, "Ada", "ada@example.test", "correct horse battery")
    assert main(["api"], _environ(database_url)) == 0
    assert capsys.readouterr().err == ""
    assert len(served) == 2


def test_api_does_not_start_when_the_list_of_internal_origins_names_a_namespace_of_the_system(
    empty_engine, database_url, served, capsys
):
    environ = _environ(database_url) | {"KOMPANY_INTERNAL_ORIGINS": "http://api.kagent.svc.cluster.local:8083"}
    assert main(["api"], environ) == 2
    assert "KOMPANY_INTERNAL_ORIGINS" in capsys.readouterr().err
    assert served == []


def test_api_serves_with_the_extension_settings_it_read(empty_engine, database_url, monkeypatch):
    seen = []
    monkeypatch.setattr("kompany.cli.uvicorn.run", lambda app, **options: seen.append(app.state.extensions))
    main(["api"], _environ(database_url) | {"KOMPANY_INTERNAL_ORIGINS": "http://radarr.arr.svc.cluster.local:7878"})
    assert seen[0].internal_origins == {"http://radarr.arr.svc.cluster.local:7878"}
    assert (seen[0].max_timeout_seconds, seen[0].max_response_bytes) == (30, 1048576)
