from kompany.cli import main


def test_migrate_without_configuration_exits_with_2(capsys):
    assert main(["migrate"], {}) == 2
    assert "KOMPANY_DATABASE_URL" in capsys.readouterr().err
