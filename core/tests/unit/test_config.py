import pytest

from kompany.config import ConfigError, load_settings

URL = "postgresql+psycopg://user:s3cret-pass@db:5432/kompany"


def test_reads_database_url():
    assert load_settings({"KOMPANY_DATABASE_URL": URL}).database_url == URL


def test_missing_everything_names_every_variable():
    with pytest.raises(ConfigError, match="KOMPANY_DATABASE_URL"):
        load_settings({})


def test_empty_value_counts_as_missing():
    with pytest.raises(ConfigError, match="KOMPANY_DATABASE_URL"):
        load_settings({"KOMPANY_DATABASE_URL": ""})


@pytest.mark.parametrize("url", ["sqlite:///kompany.db", "postgresql://user:s3cret-pass@db/kompany"])
def test_rejects_non_psycopg_url_without_leaking_it(url):
    with pytest.raises(ConfigError) as error:
        load_settings({"KOMPANY_DATABASE_URL": url})
    assert url not in str(error.value)
    assert "s3cret-pass" not in str(error.value)


def test_value_does_not_appear_in_repr():
    assert "s3cret-pass" not in repr(load_settings({"KOMPANY_DATABASE_URL": URL}))
