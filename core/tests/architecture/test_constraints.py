"""Two rules of the architecture that the imports do not show: what `kompany mcp` can ask of kagent, and that the core
names no extension."""
import ast
from pathlib import Path

from kompany.kagent import GrpcAgentIdentities, GrpcEgressRules, GrpcSandboxes, egress_client, identity, sandbox_client

SOURCE = Path(__file__).parents[2] / "src" / "kompany"
# Constraint 5 of ADR 0004, as widened by ADR 0005: identity, sandboxes, processes, files, and the reading of the egress
# policies and of the sandbox templates.
ALLOWED_METHODS = {
    "/kagent.api.v1.AgentIdentityService/ResolveAgentIdentity",
    "/kagent.api.v1.SandboxService/CreateSandbox",
    "/kagent.api.v1.SandboxService/DeleteSandbox",
    "/ateenv.v1alpha.ProcessService/StartProcess",
    "/ateenv.v1alpha.ProcessService/StreamProcessOutput",
    "/ateenv.v1alpha.FileSystemService/WriteFile",
    "/kagent.api.v1.EgressPolicyService/GetEgressPolicy",
    "/kagent.api.v1.SandboxTemplateService/ListSandboxTemplates",
}
# The first extension: the core must work for it as for any other.
EXTENSION = "github"


class RecordingChannel:
    def __init__(self, methods: list[str]) -> None:
        self._methods = methods

    def __getattr__(self, kind):
        assert kind in ("unary_unary", "unary_stream", "stream_unary"), kind
        return lambda method, **options: self._methods.append(method)


def test_the_clients_of_the_mcp_server_ask_kagent_for_nothing_beyond_what_is_allowed(monkeypatch):
    methods: list[str] = []
    for module in (identity, sandbox_client, egress_client):
        monkeypatch.setattr(module, "open_channel", lambda address: RecordingChannel(methods))
    GrpcAgentIdentities("kagent:1", 1)
    GrpcSandboxes("kagent:1", "agents", 1)
    GrpcEgressRules("kagent:1", "agents", 1)
    assert sorted(methods) == sorted(ALLOWED_METHODS)


def mentions(code: str) -> list[str]:
    """The identifiers and strings of a module that name the extension; a string that is only documentation does not."""
    tree = ast.parse(code)
    documentation = {
        id(node.value) for node in ast.walk(tree) if isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str)
    }
    found = []
    for node in ast.walk(tree):
        if id(node) in documentation:
            continue
        for field, value in ast.iter_fields(node):
            if isinstance(value, bytes):
                value = value.decode(errors="replace")
            texts = value if isinstance(value, list) else [value]
            found.extend(text for text in texts if isinstance(text, str) and EXTENSION in text.lower())
    return found


def test_the_core_names_no_extension():
    sources = [path for path in SOURCE.rglob("*.py") if not path.name.endswith("_pb2.py")]
    assert {"cli.py", "sandbox.py", "check.py", "templates.py"} <= {path.name for path in sources}
    assert {str(path.relative_to(SOURCE)): found for path in sources if (found := mentions(path.read_text()))} == {}


def test_the_checker_catches_an_extension_named_by_the_core():
    for code in (
        'if name == "github": pass',
        'DEFAULTS = ["GitHub"]',
        "def github_headers(): pass",
        "class GitHubExtension: pass",
        "x = settings.github",
        "from kompany import github",
        "f(github=True)",
        'f"the {x} of github"',
        'b"github"',
    ):
        assert mentions(code), code
    assert mentions('"""The statute writes `github.get_issue`."""\nclass A:\n    "as `github`"\n') == []
