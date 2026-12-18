import pytest

from kompany.config import (
    ConfigError,
    KagentSettings,
    McpSettings,
    load_api_settings,
    load_kagent_settings,
    load_mcp_settings,
    load_settings,
)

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


KAGENT_ENVIRON = {
    "KOMPANY_KAGENT_NAMESPACE": "kompany-agents",
    "KOMPANY_KAGENT_HARNESS": "claude",
    "KOMPANY_KAGENT_MCP_SERVER": "kompany-core.mcp",
    "KOMPANY_KUBERNETES_API_URL": "https://kubernetes.default.svc",
    "KOMPANY_KUBERNETES_TOKEN_FILE": "/var/run/secrets/kubernetes.io/serviceaccount/token",
    "KOMPANY_KUBERNETES_CA_FILE": "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt",
    "KOMPANY_KAGENT_READY_TIMEOUT": "120",
}


def test_reads_kagent_settings():
    settings = load_kagent_settings(KAGENT_ENVIRON)
    assert settings == KagentSettings(
        namespace="kompany-agents",
        harness="claude",
        mcp_server="kompany-core.mcp",
        api_url="https://kubernetes.default.svc",
        token_file="/var/run/secrets/kubernetes.io/serviceaccount/token",
        ca_file="/var/run/secrets/kubernetes.io/serviceaccount/ca.crt",
        ready_timeout=120,
    )


def test_kagent_settings_list_every_missing_variable_and_no_value():
    with pytest.raises(ConfigError) as error:
        load_kagent_settings({})
    assert all(name in str(error.value) for name in KAGENT_ENVIRON)
    with pytest.raises(ConfigError) as partial:
        load_kagent_settings({key: value for key, value in KAGENT_ENVIRON.items() if key != "KOMPANY_KAGENT_HARNESS"})
    assert "KOMPANY_KAGENT_HARNESS" in str(partial.value) and "KOMPANY_KAGENT_NAMESPACE" not in str(partial.value)


@pytest.mark.parametrize(
    "variable",
    ["KOMPANY_KAGENT_NAMESPACE", "KOMPANY_KAGENT_HARNESS", "KOMPANY_KAGENT_MCP_SERVER"],
)
@pytest.mark.parametrize("value", ["Upper", "under_score", "-leading", "trailing-", "with space", "a..b", "x" * 254])
def test_kagent_names_must_be_kubernetes_names(variable, value):
    with pytest.raises(ConfigError, match=variable) as error:
        load_kagent_settings(KAGENT_ENVIRON | {variable: value})
    assert value not in str(error.value)


def test_the_namespace_is_a_label_and_the_others_may_be_subdomains():
    with pytest.raises(ConfigError, match="KOMPANY_KAGENT_NAMESPACE"):
        load_kagent_settings(KAGENT_ENVIRON | {"KOMPANY_KAGENT_NAMESPACE": "a.b"})
    with pytest.raises(ConfigError, match="KOMPANY_KAGENT_NAMESPACE"):
        load_kagent_settings(KAGENT_ENVIRON | {"KOMPANY_KAGENT_NAMESPACE": "a" * 64})
    assert load_kagent_settings(KAGENT_ENVIRON | {"KOMPANY_KAGENT_NAMESPACE": "a" * 63}).namespace == "a" * 63
    assert load_kagent_settings(KAGENT_ENVIRON | {"KOMPANY_KAGENT_HARNESS": "a.b-c.d"}).harness == "a.b-c.d"


@pytest.mark.parametrize("url", ["http://kubernetes.default.svc", "kubernetes.default.svc", "ftp://x", "https://"])
def test_the_kubernetes_url_must_be_https(url):
    with pytest.raises(ConfigError, match="KOMPANY_KUBERNETES_API_URL"):
        load_kagent_settings(KAGENT_ENVIRON | {"KOMPANY_KUBERNETES_API_URL": url})


@pytest.mark.parametrize("value", ["0", "3601", "-1", "1.5", "ten", " 5", "٣"])
def test_the_ready_timeout_is_between_one_and_3600_seconds(value):
    with pytest.raises(ConfigError, match="KOMPANY_KAGENT_READY_TIMEOUT"):
        load_kagent_settings(KAGENT_ENVIRON | {"KOMPANY_KAGENT_READY_TIMEOUT": value})


@pytest.mark.parametrize("value", ["1", "3600"])
def test_the_ready_timeout_bounds_are_accepted(value):
    assert load_kagent_settings(KAGENT_ENVIRON | {"KOMPANY_KAGENT_READY_TIMEOUT": value}).ready_timeout == int(value)


MCP_ENVIRON = {
    "KOMPANY_DATABASE_URL": URL,
    "KOMPANY_MCP_LISTEN": "0.0.0.0:8081",
    "KOMPANY_IDP_ISSUER": "https://idp.ate-system.svc",
    "KOMPANY_IDP_JWKS_URL": "https://idp.ate-system.svc/openid/v1/jwks",
    "KOMPANY_IDP_CA_FILE": "/etc/kompany/idp-ca.crt",
    "KOMPANY_MCP_AUDIENCE": "kompany-core",
    "KOMPANY_KAGENT_GRPC_ADDRESS": "kagent-controller.kagent:8083",
    "KOMPANY_KAGENT_GRPC_TIMEOUT": "5",
    "KOMPANY_KAGENT_NAMESPACE": "kompany-agents",
}


def test_reads_mcp_settings():
    assert load_mcp_settings(MCP_ENVIRON) == McpSettings(
        database_url=URL,
        listen_host="0.0.0.0",
        listen_port=8081,
        issuer="https://idp.ate-system.svc",
        jwks_url="https://idp.ate-system.svc/openid/v1/jwks",
        ca_file="/etc/kompany/idp-ca.crt",
        audience="kompany-core",
        kagent_address="kagent-controller.kagent:8083",
        kagent_timeout=5,
        kagent_namespace="kompany-agents",
    )


@pytest.mark.parametrize("variable", sorted(MCP_ENVIRON))
def test_mcp_settings_name_each_missing_variable(variable):
    with pytest.raises(ConfigError) as error:
        load_mcp_settings({name: value for name, value in MCP_ENVIRON.items() if name != variable})
    assert variable in str(error.value)
    assert all(name not in str(error.value) for name in MCP_ENVIRON if name != variable)


def test_mcp_settings_list_every_missing_variable_together():
    with pytest.raises(ConfigError) as error:
        load_mcp_settings({})
    assert all(name in str(error.value) for name in MCP_ENVIRON)


@pytest.mark.parametrize("variable", ["KOMPANY_MCP_LISTEN", "KOMPANY_KAGENT_GRPC_ADDRESS"])
@pytest.mark.parametrize("value", ["8080", ":8080", "secret:", "secret:abc", "secret:0", "secret:65536", "secret:-1"])
def test_mcp_addresses_are_host_and_port(variable, value):
    with pytest.raises(ConfigError, match=variable) as error:
        load_mcp_settings(MCP_ENVIRON | {variable: value})
    assert "secret" not in str(error.value)


@pytest.mark.parametrize("variable", ["KOMPANY_IDP_ISSUER", "KOMPANY_IDP_JWKS_URL"])
@pytest.mark.parametrize("value", ["http://idp.example", "idp.example", "https://"])
def test_the_identity_provider_is_reached_over_https(variable, value):
    with pytest.raises(ConfigError, match=variable) as error:
        load_mcp_settings(MCP_ENVIRON | {variable: value})
    assert "idp.example" not in str(error.value)


@pytest.mark.parametrize("value", ["0", "31", "-1", "1.5", "ten", " 5", "٣"])
def test_the_kagent_timeout_is_between_one_and_30_seconds(value):
    with pytest.raises(ConfigError, match="KOMPANY_KAGENT_GRPC_TIMEOUT"):
        load_mcp_settings(MCP_ENVIRON | {"KOMPANY_KAGENT_GRPC_TIMEOUT": value})


@pytest.mark.parametrize("value", ["1", "30"])
def test_the_kagent_timeout_bounds_are_accepted(value):
    assert load_mcp_settings(MCP_ENVIRON | {"KOMPANY_KAGENT_GRPC_TIMEOUT": value}).kagent_timeout == int(value)


@pytest.mark.parametrize("value", [" core", "core ", "kagent-agent-info", "kagent-runtime", "\tcore"])
def test_the_audience_has_no_whitespace_and_is_not_one_of_kagents_services(value):
    with pytest.raises(ConfigError, match="KOMPANY_MCP_AUDIENCE") as error:
        load_mcp_settings(MCP_ENVIRON | {"KOMPANY_MCP_AUDIENCE": value})
    assert value.strip() not in str(error.value)


def test_the_namespace_of_the_mcp_settings_is_a_kubernetes_label():
    with pytest.raises(ConfigError, match="KOMPANY_KAGENT_NAMESPACE"):
        load_mcp_settings(MCP_ENVIRON | {"KOMPANY_KAGENT_NAMESPACE": "Upper"})


def test_mcp_settings_check_the_database_url_and_hide_it():
    with pytest.raises(ConfigError, match="must start with"):
        load_mcp_settings(MCP_ENVIRON | {"KOMPANY_DATABASE_URL": "sqlite:///x"})
    assert "s3cret-pass" not in repr(load_mcp_settings(MCP_ENVIRON))


def test_the_api_and_the_runs_do_not_read_the_mcp_variables():
    assert load_api_settings(API_ENVIRON).listen_port == 8080
    assert load_kagent_settings(KAGENT_ENVIRON).namespace == "kompany-agents"
    assert load_settings({"KOMPANY_DATABASE_URL": URL}).database_url == URL
