import pytest
from referencing.exceptions import Unresolvable

from kompany.catalog import CatalogError, ErrorCode, ToolDeclaration
from kompany.catalog.validation import (
    MAX_DESCRIPTION,
    MAX_INPUT_SCHEMA_BYTES,
    MAX_PARAMETER_NAME,
    MAX_TOOLS,
    content_hash,
    input_validator,
    validate_extension,
    validate_tools,
    validate_version,
)
from kompany.ledger.chain import canonical_json

SCHEMA = {"type": "object", "properties": {"b": {"type": "string"}, "a": {"type": "integer"}}, "required": ["a"]}


def tool(name="read", description="", schema=SCHEMA):
    return ToolDeclaration(name, description, schema)


def code_of(call, *args) -> ErrorCode:
    with pytest.raises(CatalogError) as error:
        call(*args)
    return error.value.code


@pytest.mark.parametrize("name", ["a", "github", "my-ext-2", "a" * 63])
def test_valid_extension_names(name):
    validate_extension(name)


@pytest.mark.parametrize("name", ["", "A", "1a", "-a", "a_b", "a.b", "a" * 64, "ab\n", "è"])
def test_invalid_extension_names(name):
    assert code_of(validate_extension, name) == ErrorCode.INVALID_EXTENSION_NAME


def test_the_core_name_is_reserved():
    assert code_of(validate_extension, "kompany") == ErrorCode.RESERVED_EXTENSION_NAME
    validate_extension("kompany2")


@pytest.mark.parametrize("version", ["1", "1.2.3", "v1.0.0-rc.1+build-5", "a" * 64])
def test_valid_versions(version):
    validate_version(version)


@pytest.mark.parametrize("version", ["", ".1", "-1", "+1", "a" * 65, "1 2", "1_0", "1\n"])
def test_invalid_versions(version):
    assert code_of(validate_version, version) == ErrorCode.INVALID_VERSION


def test_a_version_needs_at_least_one_tool():
    assert code_of(validate_tools, []) == ErrorCode.NO_TOOLS


def test_tool_count_boundary():
    assert len(validate_tools([tool(f"t{n}") for n in range(MAX_TOOLS)])) == MAX_TOOLS
    assert code_of(validate_tools, [tool(f"t{n}") for n in range(MAX_TOOLS + 1)]) == ErrorCode.TOO_MANY_TOOLS


@pytest.mark.parametrize("name", ["a", "Read_file-2", "a" * 64])
def test_valid_tool_names(name):
    validate_tools([tool(name)])


@pytest.mark.parametrize("name", ["", "read.file", "a b", "a" * 65, "è", "a\n"])
def test_invalid_tool_names(name):
    assert code_of(validate_tools, [tool(name)]) == ErrorCode.INVALID_TOOL_NAME


def test_tool_names_are_unique_and_case_sensitive():
    validate_tools([tool("read"), tool("Read")])
    assert code_of(validate_tools, [tool("read"), tool("read")]) == ErrorCode.DUPLICATE_TOOL


def test_description_boundary():
    validate_tools([tool(description="")])
    validate_tools([tool(description="x" * MAX_DESCRIPTION)])
    assert code_of(validate_tools, [tool(description="x" * (MAX_DESCRIPTION + 1))]) == ErrorCode.DESCRIPTION_TOO_LONG
    assert code_of(validate_tools, [tool(description=None)]) == ErrorCode.INVALID_DESCRIPTION
    assert code_of(validate_tools, [tool(description="a \x00 b")]) == ErrorCode.INVALID_DESCRIPTION


@pytest.mark.parametrize(
    "schema",
    [
        {},
        {"type": "string"},
        {"properties": {}},
        ["object"],
        {"type": "object", "properties": []},
        {"type": "object", "properties": {"": {}}},
        {"type": "object", "properties": {"a" * (MAX_PARAMETER_NAME + 1): {}}},
        {"type": "object", "properties": {1: {}}},
        {"type": "object", "required": "a"},
        {"type": "object", "required": ["a"]},
        {"type": "object", "properties": {"a": {}}, "required": ["b"]},
        {"type": "object", "properties": {"a": {}}, "required": [1]},
        {"type": "object", "properties": {"a": {"default": float("nan")}}},
        {"type": "object", "properties": {"a": {"default": {1, 2}}}},
        {"type": "object", "properties": {"a": {"default": (1, 2)}}},
        {"type": "object", "properties": {"a": {"default": object()}}},
        {"type": "object", "properties": {"a": {"default": {1: "x"}}}},
        {"type": "object", "properties": {"a": {"description": "bad \x00 text"}}},
        {"type": "object", "properties": {"a": {"type": "bogus"}}},
        {"type": "object", "properties": {"a": {"type": 3}}},
        {"type": "object", "properties": {"a": {"minimum": "x"}}},
        {"type": "object", "properties": {"a": {"pattern": 1}}},
        {"type": "object", "required": ["a", "a"], "properties": {"a": {}}},
        {"type": "object", "properties": {"a": {"$ref": "http://internal.example/schema"}}},
        {"type": "object", "properties": {"a": {"anyOf": [{"$ref": "other.json"}]}}},
        {"type": "object", "properties": {"a": {"$ref": "#/$defs/missing"}}},
    ],
)
def test_invalid_input_schemas(schema):
    assert code_of(validate_tools, [tool(schema=schema)]) == ErrorCode.INVALID_INPUT_SCHEMA


def test_a_schema_may_refer_to_its_own_definitions():
    schema = {"type": "object", "properties": {"a": {"$ref": "#/$defs/word"}}, "$defs": {"word": {"type": "string"}}}
    (validated,) = validate_tools([tool(schema=schema)])
    assert input_validator(validated.input_schema).is_valid({"a": "x"})
    assert not input_validator(validated.input_schema).is_valid({"a": 1})


def test_a_property_may_be_called_ref():
    validate_tools([tool(schema={"type": "object", "properties": {"$ref": {"type": "string"}}})])


def test_validating_arguments_never_downloads_a_schema(monkeypatch):
    asked = []
    monkeypatch.setattr("urllib.request.urlopen", lambda *args, **options: asked.append(args))
    schema = {"type": "object", "properties": {"a": {"$ref": "http://internal.example/schema"}}}
    with pytest.raises(Unresolvable):
        input_validator(schema).is_valid({"a": 1})
    assert asked == []


def test_deeply_nested_schema_is_refused_not_crashed():
    nested: dict = {}
    for _ in range(5000):
        nested = {"x": nested}
    assert code_of(validate_tools, [tool(schema={"type": "object", "default": nested})]) == ErrorCode.INVALID_INPUT_SCHEMA


def test_parameter_name_boundary():
    schema = {"type": "object", "properties": {"a" * MAX_PARAMETER_NAME: {}}}
    assert validate_tools([tool(schema=schema)])[0].parameters == ("a" * MAX_PARAMETER_NAME,)


def _schema_of_size(size: int) -> dict:
    base = {"type": "object", "default": ""}
    padding = size - len(canonical_json(base).encode())
    schema = {**base, "default": "x" * padding}
    assert len(canonical_json(schema).encode()) == size
    return schema


def test_input_schema_size_boundary_counts_bytes_of_the_canonical_json():
    validate_tools([tool(schema=_schema_of_size(MAX_INPUT_SCHEMA_BYTES))])
    assert code_of(validate_tools, [tool(schema=_schema_of_size(MAX_INPUT_SCHEMA_BYTES + 1))]) == ErrorCode.INPUT_SCHEMA_TOO_LARGE
    wide = {"type": "object", "default": "è" * (MAX_INPUT_SCHEMA_BYTES // 2)}
    assert len(wide["default"]) < MAX_INPUT_SCHEMA_BYTES
    assert code_of(validate_tools, [tool(schema=wide)]) == ErrorCode.INPUT_SCHEMA_TOO_LARGE


def test_parameters_are_the_sorted_top_level_properties():
    assert validate_tools([tool()])[0].parameters == ("a", "b")
    assert validate_tools([tool(schema={"type": "object"})])[0].parameters == ()
    nested = {"type": "object", "properties": {"z": {"type": "object", "properties": {"inner": {}}}}}
    assert validate_tools([tool(schema=nested)])[0].parameters == ("z",)


def test_validated_tools_are_sorted_by_name_and_do_not_alias_the_input():
    schema = {"type": "object", "properties": {"a": {}}}
    validated = validate_tools([tool("b", schema=schema), tool("a", schema=schema)])
    assert [item.name for item in validated] == ["a", "b"]
    schema["properties"]["a"]["changed"] = True
    assert validated[0].input_schema == {"type": "object", "properties": {"a": {}}}


def test_messages_name_the_tool_and_never_echo_the_schema():
    with pytest.raises(CatalogError) as error:
        validate_tools([tool("danger", schema={"type": "object", "properties": {"secret-field": 1}, "required": ["nope"]})])
    assert "danger" in str(error.value)
    assert "secret-field" not in str(error.value)


def test_content_hash_does_not_depend_on_the_declaration_order():
    first = validate_tools([tool("a"), tool("b", "other")])
    second = validate_tools([tool("b", "other"), tool("a")])
    assert content_hash(first) == content_hash(second)
    assert len(content_hash(first)) == 64


def test_content_hash_sorts_the_tools_itself():
    validated = validate_tools([tool("a"), tool("b", "other")])
    assert content_hash(validated[::-1]) == content_hash(validated)


def test_content_hash_changes_with_any_part_of_the_content():
    reference = content_hash(validate_tools([tool("a", "d")]))
    assert content_hash(validate_tools([tool("c", "d")])) != reference
    assert content_hash(validate_tools([tool("a", "e")])) != reference
    assert content_hash(validate_tools([tool("a", "d", {"type": "object"})])) != reference
