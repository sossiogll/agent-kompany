import pytest

from kompany.config import (
    ConfigError,
    ExtensionSettings,
    KagentSettings,
    McpSettings,
    internal_origin_service,
    load_api_settings,
    load_extension_settings,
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


EXTENSION_ENVIRON = {
    "KOMPANY_KAGENT_NAMESPACE": "kagent",
    "KOMPANY_SUBSTRATE_NAMESPACE": "substrate",
    "KOMPANY_NAMESPACE": "kompany",
    "KOMPANY_EXTENSION_MAX_TIMEOUT": "30",
    "KOMPANY_EXTENSION_MAX_RESPONSE_BYTES": "1048576",
}

API_ENVIRON = {
    "KOMPANY_DATABASE_URL": URL,
    "KOMPANY_API_LISTEN": "0.0.0.0:8080",
    "KOMPANY_ALLOWED_HOSTS": "Kompany.example, localhost:8080",
} | EXTENSION_ENVIRON


def test_reads_api_settings():
    settings = load_api_settings(API_ENVIRON)
    assert (settings.listen_host, settings.listen_port) == ("0.0.0.0", 8080)
    assert settings.allowed_hosts == ("kompany.example", "localhost:8080")
    assert settings.database_url == URL


def test_api_settings_list_every_missing_variable_together():
    with pytest.raises(ConfigError) as error:
        load_api_settings({})
    for name in ("KOMPANY_DATABASE_URL", "KOMPANY_API_LISTEN", "KOMPANY_ALLOWED_HOSTS", *EXTENSION_ENVIRON):
        assert name in str(error.value)


def test_api_settings_report_only_the_missing_ones():
    with pytest.raises(ConfigError) as error:
        load_api_settings({**API_ENVIRON, "KOMPANY_API_LISTEN": ""})
    assert "KOMPANY_API_LISTEN" in str(error.value)
    assert "KOMPANY_DATABASE_URL" not in str(error.value) and "KOMPANY_NAMESPACE" not in str(error.value)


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


KAGENT_ENVIRON = EXTENSION_ENVIRON | {
    "KOMPANY_KAGENT_NAMESPACE": "kompany-agents",
    "KOMPANY_KAGENT_HARNESS": "claude",
    "KOMPANY_KAGENT_MCP_SERVER": "kompany-core.mcp",
    "KOMPANY_KUBERNETES_API_URL": "https://kubernetes.default.svc",
    "KOMPANY_KUBERNETES_TOKEN_FILE": "/var/run/secrets/kubernetes.io/serviceaccount/token",
    "KOMPANY_KUBERNETES_CA_FILE": "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt",
    "KOMPANY_KAGENT_READY_TIMEOUT": "120",
    "KOMPANY_KAGENT_GRPC_ADDRESS": "kagent-controller.kagent:8083",
    "KOMPANY_KAGENT_GRPC_TIMEOUT": "5",
    "KOMPANY_KAGENT_WORKER_POOL": "kompany-pool",
    "KOMPANY_KAGENT_SNAPSHOT_LOCATION": "s3://snapshots/kompany",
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
        grpc_address="kagent-controller.kagent:8083",
        grpc_timeout=5,
        worker_pool="kompany-pool",
        snapshot_location="s3://snapshots/kompany",
        extensions=load_extension_settings(KAGENT_ENVIRON),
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
    ["KOMPANY_KAGENT_NAMESPACE", "KOMPANY_KAGENT_HARNESS", "KOMPANY_KAGENT_MCP_SERVER", "KOMPANY_KAGENT_WORKER_POOL"],
)
@pytest.mark.parametrize("value", ["Upper", "under_score", "-leading", "trailing-", "with space", "a..b", "x" * 254])
def test_kagent_names_must_be_kubernetes_names(variable, value):
    with pytest.raises(ConfigError, match=variable) as error:
        load_kagent_settings(KAGENT_ENVIRON | {variable: value})
    assert value not in str(error.value)


@pytest.mark.parametrize("variable", sorted(set(KAGENT_ENVIRON) - {"KOMPANY_INTERNAL_ORIGINS"}))
def test_kagent_settings_name_each_missing_variable_once_the_extensions_included(variable):
    with pytest.raises(ConfigError) as error:
        load_kagent_settings({name: value for name, value in KAGENT_ENVIRON.items() if name != variable})
    assert str(error.value).count(variable) == 1
    assert all(name not in str(error.value) for name in KAGENT_ENVIRON if name != variable)


def test_kagent_settings_name_every_missing_variable_in_one_error_with_none_twice():
    with pytest.raises(ConfigError) as error:
        load_kagent_settings({})
    assert str(error.value).count("KOMPANY_KAGENT_NAMESPACE") == 1
    assert "KOMPANY_EXTENSION_MAX_TIMEOUT" in str(error.value) and "KOMPANY_KAGENT_SNAPSHOT_LOCATION" in str(error.value)


@pytest.mark.parametrize("value", ["has space", "a\tb", "trailing ", " leading", "new\nline"])
def test_the_snapshot_location_has_no_white_space_and_is_not_echoed(value):
    with pytest.raises(ConfigError, match="KOMPANY_KAGENT_SNAPSHOT_LOCATION") as error:
        load_kagent_settings(KAGENT_ENVIRON | {"KOMPANY_KAGENT_SNAPSHOT_LOCATION": value})
    assert value.strip() not in str(error.value)


def test_the_snapshot_location_is_not_empty():
    with pytest.raises(ConfigError, match="KOMPANY_KAGENT_SNAPSHOT_LOCATION"):
        load_kagent_settings(KAGENT_ENVIRON | {"KOMPANY_KAGENT_SNAPSHOT_LOCATION": ""})


@pytest.mark.parametrize("value", ["8083", ":8083", "secret:", "secret:abc", "secret:0", "secret:65536"])
def test_the_grpc_address_of_the_runs_is_host_and_port(value):
    with pytest.raises(ConfigError, match="KOMPANY_KAGENT_GRPC_ADDRESS") as error:
        load_kagent_settings(KAGENT_ENVIRON | {"KOMPANY_KAGENT_GRPC_ADDRESS": value})
    assert "secret" not in str(error.value)


@pytest.mark.parametrize("value", ["0", "31", "-1", "1.5", "ten", " 5", "٣"])
def test_the_grpc_timeout_of_the_runs_is_between_one_and_30_seconds(value):
    with pytest.raises(ConfigError, match="KOMPANY_KAGENT_GRPC_TIMEOUT"):
        load_kagent_settings(KAGENT_ENVIRON | {"KOMPANY_KAGENT_GRPC_TIMEOUT": value})


@pytest.mark.parametrize("variable", ["KOMPANY_EXTENSION_MAX_TIMEOUT", "KOMPANY_NAMESPACE"])
def test_a_malformed_extension_variable_stops_the_runs_too(variable):
    with pytest.raises(ConfigError, match=variable):
        load_kagent_settings(KAGENT_ENVIRON | {variable: "Upper-0"})


def test_the_runs_read_the_internal_origins_of_the_extensions():
    origin = "http://radarr.arr.svc.cluster.local:7878"
    settings = load_kagent_settings(KAGENT_ENVIRON | {"KOMPANY_INTERNAL_ORIGINS": origin})
    assert settings.extensions.internal_origins == {origin}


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


MCP_ENVIRON = EXTENSION_ENVIRON | {
    "KOMPANY_KAGENT_MCP_TIMEOUT": "60",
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
        call_timeout=60,
        extensions=load_extension_settings(MCP_ENVIRON),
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


def test_the_api_and_the_runs_do_not_read_the_listen_and_identity_variables_of_the_mcp():
    assert load_api_settings(API_ENVIRON).listen_port == 8080
    assert load_kagent_settings(KAGENT_ENVIRON).namespace == "kompany-agents"
    assert load_settings({"KOMPANY_DATABASE_URL": URL}).database_url == URL


def extensions(**changes) -> ExtensionSettings:
    return load_extension_settings(EXTENSION_ENVIRON | changes)


def test_reads_extension_settings():
    settings = extensions(KOMPANY_INTERNAL_ORIGINS="http://radarr.arr.svc.cluster.local:7878")
    assert settings == ExtensionSettings(
        internal_origins=frozenset({"http://radarr.arr.svc.cluster.local:7878"}),
        protected_namespaces=frozenset({"kagent", "substrate", "kompany"}),
        max_timeout_seconds=30,
        max_response_bytes=1048576,
    )
    assert load_api_settings(API_ENVIRON).extensions == extensions()


@pytest.mark.parametrize("value", [None, "", "  "])
def test_no_internal_origin_is_the_default_and_allows_none(value):
    environ = EXTENSION_ENVIRON if value is None else EXTENSION_ENVIRON | {"KOMPANY_INTERNAL_ORIGINS": value}
    assert load_extension_settings(environ).internal_origins == frozenset()


def test_internal_origins_are_separated_by_commas_and_trimmed():
    settings = extensions(
        KOMPANY_INTERNAL_ORIGINS=" http://a.x.svc.cluster.local:80 ,https://b.y.svc.cluster.local:8443,http://a.x.svc.cluster.local:80"
    )
    assert settings.internal_origins == {"http://a.x.svc.cluster.local:80", "https://b.y.svc.cluster.local:8443"}


@pytest.mark.parametrize(
    "value",
    [
        ",",
        "http://a.x.svc.cluster.local:80,",
        "http://a.x.svc.cluster.local:80,,http://b.x.svc.cluster.local:80",
        "http://a.x.svc.cluster.local",
        "http://a.x.svc:80",
        "https://api.github.com",
        "http://a.x.svc.cluster.local:0",
        "http://a.x.svc.cluster.local:65536",
        "http://a.x.svc.cluster.local:80/",
        "ftp://a.x.svc.cluster.local:80",
        "a.x.svc.cluster.local:80",
        "http://A.x.svc.cluster.local:80",
    ],
)
def test_an_internal_origin_has_the_one_form_and_the_message_names_no_value(value):
    with pytest.raises(ConfigError, match="KOMPANY_INTERNAL_ORIGINS") as error:
        extensions(KOMPANY_INTERNAL_ORIGINS=value)
    assert value not in str(error.value)


@pytest.mark.parametrize("namespace", ["kagent", "substrate", "kompany"])
def test_the_processes_do_not_start_when_the_list_names_a_namespace_of_the_system(namespace):
    value = f"http://a.x.svc.cluster.local:80,http://api.{namespace}.svc.cluster.local:8083"
    with pytest.raises(ConfigError, match="KOMPANY_INTERNAL_ORIGINS") as error:
        extensions(KOMPANY_INTERNAL_ORIGINS=value)
    assert value not in str(error.value) and f"api.{namespace}" not in str(error.value)
    with pytest.raises(ConfigError):
        load_api_settings(API_ENVIRON | {"KOMPANY_INTERNAL_ORIGINS": value})


@pytest.mark.parametrize("variable", ["KOMPANY_KAGENT_NAMESPACE", "KOMPANY_SUBSTRATE_NAMESPACE", "KOMPANY_NAMESPACE"])
def test_the_namespaces_are_required_labels(variable):
    environ = {key: value for key, value in EXTENSION_ENVIRON.items() if key != variable}
    with pytest.raises(ConfigError, match=variable):
        load_extension_settings(environ)
    for value in ("Upper", "a.b", "a" * 64, "-a"):
        with pytest.raises(ConfigError, match=variable):
            extensions(**{variable: value})


@pytest.mark.parametrize(
    ("variable", "valid", "invalid"),
    [
        ("KOMPANY_EXTENSION_MAX_TIMEOUT", ["1", "3600"], ["", "0", "3601", "-1", "1.5", "abc", " 5", "٣"]),
        ("KOMPANY_EXTENSION_MAX_RESPONSE_BYTES", ["1", "10485760"], ["", "0", "10485761", "-1", "1e3", "10 MiB", "٣"]),
    ],
)
def test_the_ceilings_are_whole_numbers_inside_what_the_guest_gives(variable, valid, invalid):
    for value in valid:
        extensions(**{variable: value})
    for value in invalid:
        with pytest.raises(ConfigError, match=variable):
            extensions(**{variable: value})
    with pytest.raises(ConfigError, match=variable) as error:
        extensions(**{variable: "s3cret"})
    assert "s3cret" not in str(error.value)


def test_the_ceilings_are_read_as_numbers():
    settings = extensions(KOMPANY_EXTENSION_MAX_TIMEOUT="45", KOMPANY_EXTENSION_MAX_RESPONSE_BYTES="2048")
    assert (settings.max_timeout_seconds, settings.max_response_bytes) == (45, 2048)


@pytest.mark.parametrize("value", ["", "0", "3601", "-1", "1.5", "ten", " 5", "٣"])
def test_the_time_kagent_waits_is_between_one_and_3600_seconds(value):
    with pytest.raises(ConfigError, match="KOMPANY_KAGENT_MCP_TIMEOUT"):
        load_mcp_settings(MCP_ENVIRON | {"KOMPANY_KAGENT_MCP_TIMEOUT": value})


@pytest.mark.parametrize("longest, waited", [(30, 37), (3593, 3600), (1, 8)])
def test_the_longest_extension_leaves_seven_seconds_of_what_kagent_waits(longest, waited):
    environ = MCP_ENVIRON | {"KOMPANY_EXTENSION_MAX_TIMEOUT": str(longest)}
    assert load_mcp_settings(environ | {"KOMPANY_KAGENT_MCP_TIMEOUT": str(waited)}).call_timeout == waited
    with pytest.raises(ConfigError) as error:
        load_mcp_settings(environ | {"KOMPANY_KAGENT_MCP_TIMEOUT": str(waited - 1)})
    message = str(error.value)
    assert "KOMPANY_EXTENSION_MAX_TIMEOUT" in message and "KOMPANY_KAGENT_MCP_TIMEOUT" in message
    assert "7 seconds" in message
    assert str(longest) not in message.replace("7 seconds", "") and str(waited - 1) not in message.replace("7 seconds", "")


@pytest.mark.parametrize(
    ("origin", "service"),
    [
        ("http://radarr.arr.svc.cluster.local:7878", ("arr", "radarr")),
        ("https://a.b.svc.cluster.local:1", ("b", "a")),
        ("http://a.b.svc.cluster.local:65535", ("b", "a")),
        ("http://a.b.svc.cluster.local:65536", None),
        ("http://a.b.svc.cluster.local:0", None),
        ("http://a.b.svc.cluster.local:01", None),
        ("http://a.b.svc.cluster.local", None),
        ("http://a.b.svc.cluster.local:80\n", None),
        ("http://a.b.svc.cluster.local:80/x", None),
        ("http://a.b.c.svc.cluster.local:80", None),
        ("http://a.svc.cluster.local:80", None),
        ("https://api.github.com", None),
        ("", None),
    ],
)
def test_the_service_of_an_internal_origin(origin, service):
    assert internal_origin_service(origin) == service
