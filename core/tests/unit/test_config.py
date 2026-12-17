import pytest

from kompany.config import ConfigError, load_api_settings, load_settings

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


API_ENVIRON = {
    "KOMPANY_DATABASE_URL": URL,
    "KOMPANY_API_LISTEN": "0.0.0.0:8080",
    "KOMPANY_ALLOWED_HOSTS": "Kompany.example, localhost:8080",
}


def test_reads_api_settings():
    settings = load_api_settings(API_ENVIRON)
    assert (settings.listen_host, settings.listen_port) == ("0.0.0.0", 8080)
    assert settings.allowed_hosts == ("kompany.example", "localhost:8080")
    assert settings.database_url == URL


def test_api_settings_list_every_missing_variable_together():
    with pytest.raises(ConfigError) as error:
        load_api_settings({})
    for name in ("KOMPANY_DATABASE_URL", "KOMPANY_API_LISTEN", "KOMPANY_ALLOWED_HOSTS"):
        assert name in str(error.value)


def test_api_settings_report_only_the_missing_ones():
    with pytest.raises(ConfigError) as error:
        load_api_settings({"KOMPANY_DATABASE_URL": URL, "KOMPANY_ALLOWED_HOSTS": "a"})
    assert "KOMPANY_API_LISTEN" in str(error.value)
    assert "KOMPANY_DATABASE_URL" not in str(error.value)


def test_api_settings_check_the_database_url_like_the_others():
    with pytest.raises(ConfigError, match="must start with"):
        load_api_settings({**API_ENVIRON, "KOMPANY_DATABASE_URL": "sqlite:///x"})


@pytest.mark.parametrize("listen", ["8080", ":8080", "host:", "host:abc", "host:0", "host:65536", "host:-1", "host:८०"])
def test_api_settings_reject_a_malformed_listen_address(listen):
    with pytest.raises(ConfigError, match="KOMPANY_API_LISTEN"):
        load_api_settings({**API_ENVIRON, "KOMPANY_API_LISTEN": listen})


@pytest.mark.parametrize("listen, expected", [("host:1", ("host", 1)), ("host:65535", ("host", 65535)), ("[::1]:80", ("::1", 80))])
def test_api_settings_accept_the_port_bounds_and_ipv6(listen, expected):
    settings = load_api_settings({**API_ENVIRON, "KOMPANY_API_LISTEN": listen})
    assert (settings.listen_host, settings.listen_port) == expected


@pytest.mark.parametrize("hosts", [" ", ",", "a,,b", "a,"])
def test_api_settings_reject_empty_hosts(hosts):
    with pytest.raises(ConfigError, match="KOMPANY_ALLOWED_HOSTS"):
        load_api_settings({**API_ENVIRON, "KOMPANY_ALLOWED_HOSTS": hosts})


def test_api_settings_repr_hides_the_database_url():
    assert "s3cret-pass" not in repr(load_api_settings(API_ENVIRON))
