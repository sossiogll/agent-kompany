from kompany.cli import main


def test_migrate_without_configuration_exits_with_2(capsys):
    assert main(["migrate"], {}) == 2
    assert "KOMPANY_DATABASE_URL" in capsys.readouterr().err


def test_api_without_listen_address_exits_with_2(capsys):
    environ = {"KOMPANY_DATABASE_URL": "postgresql+psycopg://u:p@db/k", "KOMPANY_ALLOWED_HOSTS": "example.test"}
    assert main(["api"], environ) == 2
    assert "KOMPANY_API_LISTEN" in capsys.readouterr().err
