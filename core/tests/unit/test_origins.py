import pytest

from kompany.catalog import CatalogError, ErrorCode, check_origin
from kompany.config import ExtensionSettings

INTERNAL = "http://radarr.arr.svc.cluster.local:7878"
SECURE_INTERNAL = "https://grafana.monitoring.svc.cluster.local:3000"
SETTINGS = ExtensionSettings(
    internal_origins=frozenset({INTERNAL, SECURE_INTERNAL, "http://api.kagent.svc.cluster.local:8083"}),
    protected_namespaces=frozenset({"kagent", "substrate", "kompany"}),
    max_timeout_seconds=30,
    max_response_bytes=1024,
)
NOTHING = ExtensionSettings(frozenset(), SETTINGS.protected_namespaces, 30, 1024)


def code_of(origin: str, settings=SETTINGS) -> ErrorCode:
    with pytest.raises(CatalogError) as error:
        check_origin(origin, settings)
    return error.value.code


@pytest.mark.parametrize(
    "origin",
    [
        "https://api.github.com",
        "https://api.github.com:8443",
        "https://a.b",
        "https://xn--nxasmq6b.example",
        "https://a-b.c-d.example.com:1",
        "https://a.example.com:65535",
        "https://" + ".".join(["a" * 63] * 3) + ".com",
        "https://1.2.3.x",
        INTERNAL,
        SECURE_INTERNAL,
    ],
)
def test_accepted_origins(origin):
    check_origin(origin, SETTINGS)


@pytest.mark.parametrize(
    "origin",
    [
        "",
        "https://",
        "api.github.com",
        "https:/api.github.com",
        "ftp://api.github.com",
        "HTTPS://api.github.com",
        "http://api.github.com",
        "http://api.github.com:80",
        "https://API.github.com",
        "https://github",
        "https://github.com/",
        "https://github.com/path",
        "https://github.com?q=1",
        "https://github.com#f",
        "https://user@github.com",
        "https://user:pw@github.com",
        "https://*.github.com",
        "https://github.com:",
        "https://github.com:0",
        "https://github.com:65536",
        "https://github.com:080",
        "https://github.com:443",
        "https://github.com:8o",
        "https://github.com:80:90",
        "https://github.com.",
        "https://.github.com",
        "https://a..com",
        "https://-a.com",
        "https://a-.com",
        "https://a_b.com",
        "https://[::1]",
        "https://[::1]:8443",
        "https://127.0.0.1",
        "https://127.0.0.1:8443",
        "https://10.0.0.1",
        "https://a.123",
        "https://1.2.3.4.5",
        "https://" + "a" * 64 + ".com",
        "https://" + ".".join(["a" * 63] * 4) + ".com",
        "https://é.example.com",
        "https://a.example.com\n",
        "https://a.example.com ",
        " https://a.example.com",
        "https://a.example.com:8443\n",
        "https://localhost",
        "https://localhost:8443",
        "https://app.localhost",
        "https://foo.local",
        "https://foo.internal",
        "https://svc.internal",
        "https://foo.svc",
        "https://foo.bar.svc",
        "https://foo.bar.svc:443",
        "https://foo.bar.svc.cluster.local",
        "https://foo.svc.cluster.local",
        "https://foo.cluster.local",
        "https://foo.bar.baz.svc.cluster.local:80",
        "http://foo.bar.svc.cluster.local",
        "http://foo.bar.svc.cluster.local:0",
        "http://foo.bar.svc.cluster.local:65536",
        "http://foo.bar.svc.cluster.local:0080",
        "http://foo.bar.svc.cluster.local:80/",
        "http://foo.bar.svc.cluster.local.:80",
        "http://Foo.bar.svc.cluster.local:80",
        "ftp://foo.bar.svc.cluster.local:80",
        "http://foo.bar.svc.cluster.local:80\n",
        "http://-foo.bar.svc.cluster.local:80",
        "http://user@foo.bar.svc.cluster.local:80",
    ],
)
def test_malformed_origins_are_invalid_and_never_a_second_way_to_write_one(origin):
    assert code_of(origin) == ErrorCode.INVALID_ORIGIN


def test_a_service_of_the_cluster_needs_the_installation_to_grant_it():
    assert code_of("http://sonarr.arr.svc.cluster.local:8989") == ErrorCode.ORIGIN_NOT_ALLOWED
    assert code_of(INTERNAL, NOTHING) == ErrorCode.ORIGIN_NOT_ALLOWED
    # An exact match: the same service on another port or with another scheme is another origin.
    assert code_of("http://radarr.arr.svc.cluster.local:7879") == ErrorCode.ORIGIN_NOT_ALLOWED
    assert code_of("https://radarr.arr.svc.cluster.local:7878") == ErrorCode.ORIGIN_NOT_ALLOWED


@pytest.mark.parametrize("namespace", ["kagent", "substrate", "kompany"])
def test_the_namespaces_of_the_system_are_never_granted_even_when_the_list_names_them(namespace):
    origin = f"http://api.{namespace}.svc.cluster.local:8083"
    settings = ExtensionSettings(frozenset({origin}), SETTINGS.protected_namespaces, 30, 1024)
    assert code_of(origin, settings) == ErrorCode.ORIGIN_NOT_ALLOWED
    assert code_of(origin, NOTHING) == ErrorCode.ORIGIN_NOT_ALLOWED


def test_the_same_function_answers_again_when_the_installation_changes():
    check_origin(INTERNAL, SETTINGS)
    assert code_of(INTERNAL, NOTHING) == ErrorCode.ORIGIN_NOT_ALLOWED


def test_a_message_does_not_promise_more_than_the_text_of_the_origin():
    with pytest.raises(CatalogError) as error:
        check_origin("https://foo.bar.svc", SETTINGS)
    assert "https://foo.bar.svc" in str(error.value)
