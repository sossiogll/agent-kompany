import pytest
from pydantic import ValidationError
from support_manifest import SETTINGS, manifest, manifest_document, tool

from kompany.catalog import CatalogError, ErrorCode, ExtensionManifest, canonical_manifest
from kompany.catalog.manifest import (
    MAX_COMMAND,
    MAX_EGRESS,
    MAX_ENV,
    MAX_ORIGIN_LENGTH,
    MAX_TOOLS,
)
from kompany.catalog.validation import manifest_hash, runtime_of, validate_manifest
from kompany.config import ExtensionSettings

DIGEST = "@sha256:" + "a" * 64


def refused(**changes) -> None:
    with pytest.raises(ValidationError):
        ExtensionManifest.model_validate(manifest_document(**changes))


def code_of(**changes) -> ErrorCode:
    with pytest.raises(CatalogError) as error:
        validate_manifest(manifest(**changes), SETTINGS)
    return error.value.code


def test_a_valid_manifest_is_accepted_and_serialized_with_the_name_of_its_schema_field():
    parsed = manifest()
    assert parsed.model_dump(mode="json", by_alias=True)["schema"] == 1
    assert parsed.egress[0].credential.prefix == ""


@pytest.mark.parametrize(
    "changes",
    [
        {"schema": 2},
        {"schema": True},
        {"schema": "1"},
        {"transport": "http"},
        {"unknown": 1},
        {"name": "Files"},
        {"name": ""},
        {"version": ""},
        {"version": ".1"},
        {"image": "registry.example/files:latest"},
        {"image": "registry.example/files@sha256:" + "a" * 63},
        {"image": "registry.example/files@sha256:" + "A" * 64},
        {"image": " registry.example/files" + DIGEST},
        {"image": "x" * 1100 + DIGEST},
        {"command": []},
        {"command": [""]},
        {"command": ["a\x00b"]},
        {"command": ["x" * 4097]},
        {"command": ["x"] * (MAX_COMMAND + 1)},
        {"command": "server"},
        {"env": {"lower": "x"}},
        {"env": {"1A": "x"}},
        {"env": {"A" * 129: "x"}},
        {"env": {"A": "x\x00"}},
        {"env": {"A": "x" * 4097}},
        {"env": {"A": 1}},
        {"env": {f"V{n}": "x" for n in range(MAX_ENV + 1)}},
        {"egress": [{"origin": "https://a.example.com"}] * (MAX_EGRESS + 1)},
        {"egress": [{"origin": "https://a.example.com", "extra": 1}]},
        {"egress": [{"origin": "h" * (MAX_ORIGIN_LENGTH + 1)}]},
        {"egress": [{"origin": "https://a.example.com", "credential": {"name": "", "header": "Authorization"}}]},
        {"egress": [{"origin": "https://a.example.com", "credential": {"name": "a/b", "header": "Authorization"}}]},
        {"egress": [{"origin": "https://a.example.com", "credential": {"name": "k" * 254, "header": "Authorization"}}]},
        {"egress": [{"origin": "https://a.example.com", "credential": {"name": "k", "header": "Bad Header"}}]},
        {"egress": [{"origin": "https://a.example.com", "credential": {"name": "k", "header": "H" * 129}}]},
        {"egress": [{"origin": "https://a.example.com", "credential": {"name": "k", "header": "H", "prefix": "é"}}]},
        {"egress": [{"origin": "https://a.example.com", "credential": {"name": "k", "header": "H", "prefix": "p" * 65}}]},
        {"egress": [{"origin": "https://a.example.com", "credential": {"name": "k", "header": "H", "prefix": "a\nb"}}]},
        {"limits": {"timeout_seconds": 0, "max_response_bytes": 1}},
        {"limits": {"timeout_seconds": 1, "max_response_bytes": 0}},
        {"limits": {"timeout_seconds": 1.5, "max_response_bytes": 1}},
        {"limits": {"timeout_seconds": True, "max_response_bytes": 1}},
        {"limits": {"timeout_seconds": 1}},
        {"tools": []},
    ],
)
def test_the_form_of_a_manifest_is_strict(changes):
    refused(**changes)


def test_every_field_without_a_default_is_required():
    for field in ("schema", "name", "version", "image", "transport", "command", "limits", "tools"):
        document = manifest_document()
        del document[field]
        with pytest.raises(ValidationError):
            ExtensionManifest.model_validate(document)
    document = manifest_document()
    del document["env"], document["egress"]
    assert ExtensionManifest.model_validate(document).egress == []


@pytest.mark.parametrize(
    "tool_changes",
    [{"effect": "write"}, {"audience": "core"}, {"effect": None}, {"description": "x" * 4097}, {"name": "a.b"}, {"input_schema": []}],
)
def test_a_tool_declares_only_what_the_contract_knows(tool_changes):
    declared = tool("a").model_dump() | tool_changes
    refused(tools=[declared])


def test_the_tool_count_is_bounded_by_the_form():
    assert ExtensionManifest.model_validate(manifest_document(tools=[tool(f"t{n}") for n in range(MAX_TOOLS)]))
    refused(tools=[tool(f"t{n}").model_dump() for n in range(MAX_TOOLS + 1)])


@pytest.mark.parametrize(
    "name",
    ["KAGENT_TOKEN", "KAGENT_", "ATE_ANYTHING", "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
     "NODE_EXTRA_CA_CERTS", "AWS_CA_BUNDLE", "GIT_SSL_CAINFO"],
)
def test_the_names_the_sandbox_sets_are_refused(name):
    assert code_of(env={name: "x"}) == ErrorCode.RESERVED_ENVIRONMENT_VARIABLE


@pytest.mark.parametrize("name", ["KAGENT", "XKAGENT_A", "ATE", "SSL_CERT", "FILES_ROOT", "_ATE_X"])
def test_other_names_are_accepted(name):
    validate_manifest(manifest(env={name: "x"}), SETTINGS)


def test_an_origin_is_judged_by_the_one_function():
    assert code_of(egress=[{"origin": "http://example.com"}]) == ErrorCode.INVALID_ORIGIN
    assert code_of(egress=[{"origin": "http://other.arr.svc.cluster.local:80"}]) == ErrorCode.ORIGIN_NOT_ALLOWED
    validate_manifest(manifest(egress=[{"origin": "http://radarr.arr.svc.cluster.local:7878"}]), SETTINGS)


def test_an_origin_declared_twice_is_refused_whatever_its_credential():
    twice = [{"origin": "https://a.example.com"}, {"origin": "https://a.example.com", "credential": {"name": "k", "header": "H"}}]
    assert code_of(egress=twice) == ErrorCode.DUPLICATE_ORIGIN


def test_limits_stay_under_the_ceiling_of_the_installation_and_the_message_says_it():
    ceiling = SETTINGS.max_timeout_seconds
    validate_manifest(manifest(limits={"timeout_seconds": ceiling, "max_response_bytes": SETTINGS.max_response_bytes}), SETTINGS)
    with pytest.raises(CatalogError, match=str(ceiling)) as error:
        validate_manifest(manifest(limits={"timeout_seconds": ceiling + 1, "max_response_bytes": 1}), SETTINGS)
    assert error.value.code == ErrorCode.LIMIT_TOO_HIGH
    with pytest.raises(CatalogError, match=str(SETTINGS.max_response_bytes)) as error:
        validate_manifest(manifest(limits={"timeout_seconds": 1, "max_response_bytes": SETTINGS.max_response_bytes + 1}), SETTINGS)
    assert error.value.code == ErrorCode.LIMIT_TOO_HIGH


def test_the_ceiling_is_the_installations_not_a_constant():
    lower = ExtensionSettings(frozenset(), SETTINGS.protected_namespaces, 10, 100)
    validate_manifest(manifest(limits={"timeout_seconds": 10, "max_response_bytes": 100}), lower)
    with pytest.raises(CatalogError) as error:
        validate_manifest(manifest(limits={"timeout_seconds": 11, "max_response_bytes": 1}), lower)
    assert error.value.code == ErrorCode.LIMIT_TOO_HIGH


def test_the_name_of_the_core_and_a_long_exposed_name_are_refused():
    assert code_of(extension="kompany") == ErrorCode.RESERVED_EXTENSION_NAME
    assert code_of(tools=[tool("a" * 42)]) == ErrorCode.EXPOSED_NAME_TOO_LONG


def test_the_tools_go_through_the_rules_of_the_catalog():
    assert code_of(tools=[tool("a"), tool("a")]) == ErrorCode.DUPLICATE_TOOL
    assert code_of(tools=[tool("a", "", {"type": "string"})]) == ErrorCode.INVALID_INPUT_SCHEMA


def canonical(parsed: ExtensionManifest, settings=SETTINGS) -> dict:
    validated = validate_manifest(parsed, settings)
    return canonical_manifest(validated.name, validated.version, 1, validated.runtime, validated.tools)


def hash_of(**changes) -> str:
    return validate_manifest(manifest(**changes), SETTINGS).content_hash


TWO_ORIGINS = [
    {"origin": "https://b.example.com", "credential": {"name": "k", "header": "Authorization", "prefix": "Bearer "}},
    {"origin": "https://a.example.com"},
]


def test_the_hash_is_the_hash_of_the_canonical_form():
    validated = validate_manifest(manifest(egress=TWO_ORIGINS), SETTINGS)
    assert validated.content_hash == manifest_hash(canonical(manifest(egress=TWO_ORIGINS)))
    assert len(validated.content_hash) == 64


def test_the_order_of_the_tools_and_the_egress_does_not_change_the_hash():
    first = hash_of(tools=[tool("a"), tool("b")], egress=TWO_ORIGINS)
    assert hash_of(tools=[tool("b"), tool("a")], egress=TWO_ORIGINS[::-1]) == first


def test_the_canonical_form_is_sorted_and_always_has_the_credential_and_its_prefix():
    form = canonical(manifest(tools=[tool("b"), tool("a")], egress=TWO_ORIGINS))
    assert [tool["name"] for tool in form["tools"]] == ["a", "b"]
    assert form["egress"] == [
        {"origin": "https://a.example.com", "credential": None},
        {"origin": "https://b.example.com", "credential": {"name": "k", "header": "Authorization", "prefix": "Bearer "}},
    ]
    assert canonical(manifest(egress=[{"origin": "https://a.example.com", "credential": {"name": "k", "header": "H"}}]))[
        "egress"
    ][0]["credential"]["prefix"] == ""
    assert form["schema"] == 1


def test_a_default_written_out_is_the_same_manifest():
    explicit = [{"origin": "https://a.example.com", "credential": None}]
    assert hash_of(egress=explicit) == hash_of(egress=[{"origin": "https://a.example.com"}])
    with_prefix = [{"origin": "https://a.example.com", "credential": {"name": "k", "header": "H", "prefix": ""}}]
    without = [{"origin": "https://a.example.com", "credential": {"name": "k", "header": "H"}}]
    assert hash_of(egress=with_prefix) == hash_of(egress=without)


CHANGES = {
    "name": {"extension": "other"},
    "version": {"version": "2.0.0"},
    "image": {"image": "registry.example/files@sha256:" + "b" * 64},
    "command": {"command": ["/server/files", "stdio", "--read-only"]},
    "command order": {"command": ["stdio", "/server/files"]},
    "env value": {"env": {"FILES_ROOT": "/other"}},
    "env name": {"env": {"OTHER": "/data"}},
    "origin": {"egress": [{"origin": "https://other.example.com", "credential": {"name": "token", "header": "Authorization"}}]},
    "credential name": {"egress": [{"origin": "https://api.example.com", "credential": {"name": "other", "header": "Authorization"}}]},
    "credential header": {"egress": [{"origin": "https://api.example.com", "credential": {"name": "token", "header": "X-Key"}}]},
    "credential prefix": {"egress": [{"origin": "https://api.example.com", "credential": {"name": "token", "header": "Authorization", "prefix": "Bearer "}}]},
    "no credential": {"egress": [{"origin": "https://api.example.com"}]},
    "timeout": {"limits": {"timeout_seconds": 21, "max_response_bytes": 262144}},
    "size": {"limits": {"timeout_seconds": 20, "max_response_bytes": 262145}},
    "tool name": {"tools": [tool("write")]},
    "tool description": {"tools": [tool("read", "Reads")]},
    "tool schema": {"tools": [tool("read", "", {"type": "object", "properties": {"a": {}}})]},
}


@pytest.mark.parametrize("what", CHANGES)
def test_any_field_that_changes_changes_the_hash(what):
    assert hash_of(**CHANGES[what]) != hash_of()


def test_the_runtime_is_what_the_manifest_has_besides_its_name_version_and_tools():
    parsed = manifest(egress=TWO_ORIGINS)
    assert set(runtime_of(parsed)) == {"image", "transport", "command", "env", "egress", "limits"}
    document = parsed.model_dump(mode="json", by_alias=True)
    # The same document but for the order of the egress and of the tools, which the canonical form sorts.
    assert canonical(parsed) | {"tools": [], "egress": []} == document | {"tools": [], "egress": []}
