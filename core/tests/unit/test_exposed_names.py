import pytest

from kompany.catalog import MAX_EXPOSED_NAME, exposed_name, tool_id
from kompany.catalog.validation import EXTENSION_NAME, TOOL_NAME

EXTENSIONS = ["a", "github", "my-ext", "x1", "a-1-b", "kompany", "z" * 63]
TOOLS = ["get_issue", "x", "a-b", "a__b", "__x", "x__", "_", "___", "t1", "A_Z", "-", "9", "a" * 64, "_a", "a_"]


def test_a_statute_id_becomes_its_exposed_name():
    assert exposed_name("github.get_issue") == "github__get_issue"
    assert exposed_name("kompany.x") == "kompany__x"


@pytest.mark.parametrize("extension", EXTENSIONS)
@pytest.mark.parametrize("tool", TOOLS)
def test_the_two_are_exact_inverses_on_every_valid_pair(extension, tool):
    assert EXTENSION_NAME.fullmatch(extension) and TOOL_NAME.fullmatch(tool)
    assert tool_id(exposed_name(f"{extension}.{tool}")) == f"{extension}.{tool}"


@pytest.mark.parametrize("extension", EXTENSIONS)
@pytest.mark.parametrize("tool", TOOLS)
def test_a_name_is_translated_back_to_the_same_name(extension, tool):
    exposed = f"{extension}__{tool}"
    assert exposed_name(tool_id(exposed)) == exposed


def test_the_first_separator_splits_so_a_tool_can_contain_one():
    assert tool_id("github__a__b") == "github.a__b"
    assert tool_id("a___b") == "a._b"


@pytest.mark.parametrize(
    "name",
    [
        "",
        "github",
        "github.get_issue",
        "github_get_issue",
        "__get_issue",
        "github__",
        "Github__get_issue",
        "1github__get_issue",
        "git_hub__get_issue",
        "-github__get_issue",
        "github__get.issue",
        "github__get issue",
        "github__get\n",
        "github__" + "a" * 65,
        "z" * 64 + "__x",
        "github__é",
    ],
)
def test_a_name_that_is_not_an_extension_and_a_tool_gives_none(name):
    assert tool_id(name) is None


def test_the_limit_is_the_providers_sixty_four_minus_sixteen_for_a_harness_prefix():
    assert MAX_EXPOSED_NAME == 64 - 16
