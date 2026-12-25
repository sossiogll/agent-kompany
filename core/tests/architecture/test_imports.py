import ast
from collections.abc import Iterator
from pathlib import Path

import pytest

PACKAGE = "kompany"
SOURCE = Path(__file__).parents[2] / "src" / PACKAGE

# A module may import its own layer or a lower one, never a higher one.
LAYERS = ("config", "kagent", "storage", "ledger", "catalog", "access", "costs", "org", "tasks", "extensions", "runs", "mcp", "api", "cli")

# What a layer must not import although it sits above it: the API reads the database and never talks to kagent, and the
# MCP server admits calls from the database alone: it neither applies a statute nor shares anything with the API. The tasks
# live in the database: what follows a run on kagent is the runs process.
FORBIDDEN_IMPORTS = {"api": ("kagent", "extensions", "runs", "mcp"), "extensions": ("org", "tasks"), "mcp": ("runs", "api"), "tasks": ("kagent",)}

# What the MCP server takes of kagent: what running a tool needs. Nothing that writes an object or reaches Kubernetes.
MCP_KAGENT_NAMES = {
    "AgentIdentities", "EgressRules", "KagentError", "KagentErrorCode", "OutputTooLarge", "Sandbox", "Sandboxes",
    "TemplateSpec", "render_policy",
}

# Only psycopg is allowed: tests must hit the same engine as production.
FORBIDDEN_DRIVERS = {
    "sqlite3", "aiosqlite", "psycopg2", "asyncpg", "pg8000", "pymysql", "MySQLdb", "oracledb", "cx_Oracle", "pyodbc",
}

# Each of these libraries has one home, so a second one cannot appear beside it: password hashing in `access`, gRPC and
# protobuf (the way to kagent) in `kagent`, tokens and the MCP SDK in `mcp`.
LIBRARY_LAYERS = {
    "argon2": "access",
    "grpc": "kagent",
    "google": "kagent",
    "jwt": "mcp",
    "mcp": "mcp",
    "mcp_types": "mcp",
}


def _imports(tree: ast.AST, package: list[str]) -> Iterator[list[str]]:
    """Absolute dotted names (as parts) imported by a module living in `package`."""
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                yield alias.name.split(".")
        elif isinstance(node, ast.ImportFrom):
            base = package[: len(package) - (node.level - 1)] if node.level else []
            module = base + (node.module.split(".") if node.module else [])
            if module == [PACKAGE]:
                # `from kompany import storage` imports a submodule, not a name.
                for alias in node.names:
                    yield module + [alias.name]
            else:
                yield module


def _kagent_reach(tree: ast.AST, package: list[str]) -> Iterator[str]:
    """What a module of the MCP layer takes of kagent beyond its list; a submodule or the whole package counts."""
    kagent = f"{PACKAGE}.kagent"
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            yield from (alias.name for alias in node.names if alias.name.startswith(kagent))
        elif isinstance(node, ast.ImportFrom):
            base = package[: len(package) - (node.level - 1)] if node.level else []
            module = ".".join(base + (node.module.split(".") if node.module else []))
            if module == kagent:
                yield from (f"{module}.{alias.name}" for alias in node.names if alias.name not in MCP_KAGENT_NAMES)
            elif module.startswith(f"{kagent}."):
                yield module
            elif module == PACKAGE:
                yield from (kagent for alias in node.names if alias.name == "kagent")


def violations(sources: dict[str, str]) -> list[str]:
    """`sources` maps a module path relative to the package (`ledger/log.py`) to its code."""
    found = []
    for path, code in sources.items():
        parts = Path(path).with_suffix("").parts
        package = [PACKAGE, *parts[:-1]]
        layer = parts[0]
        if layer == "__init__":
            continue
        if layer not in LAYERS:
            found.append(f"{path}: top-level module {layer!r} is not in LAYERS")
            continue
        if layer == "mcp":
            found.extend(f"{path}: {layer} must not take {name}" for name in _kagent_reach(ast.parse(code), package))
        for imported in _imports(ast.parse(code), package):
            if imported[0] in FORBIDDEN_DRIVERS:
                found.append(f"{path}: imports forbidden driver {imported[0]}")
            if LIBRARY_LAYERS.get(imported[0], layer) != layer:
                found.append(f"{path}: imports {imported[0]} outside the {LIBRARY_LAYERS[imported[0]]} layer")
            if imported[0] == PACKAGE and len(imported) > 1:
                target = imported[1]
                if target not in LAYERS:
                    found.append(f"{path}: imports unknown module {target!r}")
                elif LAYERS.index(target) > LAYERS.index(layer):
                    found.append(f"{path}: {layer} imports the higher layer {target}")
                elif target in FORBIDDEN_IMPORTS.get(layer, ()):
                    found.append(f"{path}: {layer} must not import {target}")
    return found


def _read_package() -> dict[str, str]:
    return {
        str(path.relative_to(SOURCE)): path.read_text()
        for path in SOURCE.rglob("*.py")
        if "migrations" not in path.relative_to(SOURCE).parts
    }


def test_package_respects_layers_and_drivers():
    sources = _read_package()
    assert {"config.py", "cli.py", "ledger/log.py", "storage/tables.py", "access/passwords.py", "api/app.py", "kagent/client.py", "runs/desired.py", "runs/apply.py", "runs/worker.py", "mcp/admission.py", "mcp/server.py", "mcp/tokens.py", "kagent/identity.py", "kagent/door.py", "kagent/sandboxes.py", "kagent/objects.py", "kagent/channel.py", "kagent/credential.py", "kagent/sandbox_client.py", "runs/check.py", "runs/rejection.py", "extensions/bridge.py", "extensions/templates.py", "mcp/sandbox.py", "kagent/egress_client.py", "costs/estimate.py", "costs/prices.py", "tasks/tasks.py", "tasks/runs.py"} <= sources.keys()
    assert violations(sources) == []


def test_migrations_use_no_forbidden_driver():
    for path in (SOURCE / "storage" / "migrations").rglob("*.py"):
        assert violations({"storage/migration.py": path.read_text()}) == [], path


def test_checker_catches_a_higher_layer_import():
    assert violations({"storage/engine.py": "from kompany.ledger import append"})
    assert violations({"ledger/log.py": "import kompany.cli"})
    assert violations({"config.py": "from kompany import storage"})
    assert violations({"storage/engine.py": "from .. import ledger"})
    assert violations({"storage/engine.py": "from ..ledger.log import append"})


def test_checker_allows_same_and_lower_layers():
    assert violations({"ledger/log.py": "from kompany.storage.tables import event\nfrom kompany.ledger.chain import x"}) == []
    assert violations({"ledger/log.py": "from . import chain\nfrom .chain import x"}) == []


def test_checker_catches_forbidden_drivers_and_unknown_modules():
    assert violations({"storage/engine.py": "import sqlite3"})
    assert violations({"storage/engine.py": "from psycopg2 import connect"})
    assert violations({"web.py": ""})


def test_checker_confines_argon2_to_the_access_layer():
    assert violations({"api/routes.py": "from argon2 import PasswordHasher"})
    assert violations({"ledger/log.py": "import argon2"})
    assert violations({"access/passwords.py": "from argon2 import PasswordHasher"}) == []


def test_checker_confines_grpc_and_protobuf_to_the_kagent_layer():
    assert violations({"mcp/server.py": "import grpc"})
    assert violations({"runs/apply.py": "from grpc import StatusCode"})
    assert violations({"mcp/server.py": "from google.protobuf import message"})
    assert violations({"kagent/identity.py": "import grpc\nfrom google.protobuf import message"}) == []


def test_checker_confines_the_token_library_and_the_sdk_to_the_mcp_layer():
    assert violations({"api/routes.py": "import jwt"})
    assert violations({"access/sessions.py": "from jwt import PyJWKClient"})
    assert violations({"api/routes.py": "from mcp.server import Server"})
    assert violations({"kagent/identity.py": "import mcp_types"})
    assert violations({"mcp/server.py": "import jwt\nfrom mcp.server import Server\nimport mcp_types"}) == []


def test_the_sdk_is_not_taken_for_the_mcp_layer_of_the_package():
    assert violations({"mcp/server.py": "from kompany.mcp.errors import ServerCode\nfrom .errors import ServerCode"}) == []
    assert violations({"cli.py": "from kompany.mcp import admit\nfrom kompany import mcp"}) == []


def test_checker_keeps_the_api_above_access_and_below_the_cli():
    assert violations({"access/owner.py": "from kompany.api import create_app"})
    assert violations({"api/app.py": "from kompany.cli import main"})
    assert violations({"api/app.py": "from kompany.access import log_in"}) == []


def test_checker_keeps_the_catalog_between_the_ledger_and_access():
    assert violations({"catalog/registry.py": "from kompany.access import log_in"})
    assert violations({"ledger/log.py": "from kompany.catalog import register_version"})
    assert violations({"catalog/registry.py": "from kompany import ledger\nfrom kompany.storage.tables import event"}) == []


def test_checker_keeps_the_org_layer_between_access_and_the_api():
    assert violations({"access/owner.py": "from kompany.org import propose"})
    assert violations({"org/proposals.py": "from kompany.api import create_app"})
    assert violations({"org/proposals.py": "from kompany import ledger\nfrom kompany.catalog import get_version"}) == []
    assert violations({"api/routes.py": "from kompany.org import propose"}) == []


def test_checker_keeps_the_costs_below_the_statute():
    assert violations({"costs/estimate.py": "from kompany.org import read_statute"})
    assert violations({"access/owner.py": "from kompany.costs import add_price"})
    assert violations({"org/document.py": "from kompany.costs import CURRENCY"}) == []


def test_checker_keeps_the_tasks_above_the_statute_and_apart_from_kagent_and_the_extensions():
    assert violations({"org/approvals.py": "from kompany.tasks import start_next"})
    assert violations({"tasks/runs.py": "from kompany.runs import apply_version"})
    assert violations({"tasks/runs.py": "from kompany.kagent import Kagent"})
    assert violations({"extensions/bridge.py": "from kompany.tasks import get_task"})
    assert violations({"tasks/runs.py": "from kompany import ledger\nfrom kompany.org import read_statute"}) == []
    assert violations({"runs/worker.py": "from kompany.tasks import start_next"}) == []
    assert violations({"api/routes.py": "from kompany.tasks import create_task"}) == []


def test_checker_keeps_kagent_apart_from_the_statute_and_the_database():
    assert violations({"kagent/client.py": "from kompany.org import approve"})
    assert violations({"kagent/client.py": "from kompany.storage.tables import event"})
    assert violations({"config.py": "from kompany.kagent import render"})
    assert violations({"kagent/client.py": "from kompany.config import KagentSettings"}) == []


def test_checker_puts_runs_above_org_and_kagent_and_below_the_api():
    assert violations({"org/approvals.py": "from kompany.runs import desired_agents"})
    assert violations({"kagent/agents.py": "from kompany.runs import desired_agents"})
    assert violations({"runs/desired.py": "from kompany.api import create_app"})
    assert violations({"runs/desired.py": "from kompany.kagent import AgentSpec\nfrom kompany.org import approve"}) == []


def test_checker_keeps_the_api_away_from_kagent_and_the_runs():
    assert violations({"api/routes.py": "from kompany.kagent import AgentSpec"})
    assert violations({"api/routes.py": "from kompany.runs import apply_version"})
    assert violations({"api/routes.py": "from kompany import kagent"})
    assert violations({"api/routes.py": "from ..runs.apply import apply_version"})
    assert violations({"cli.py": "from kompany.runs import apply_version\nfrom kompany.kagent import AgentSpec"}) == []


def test_checker_puts_the_mcp_layer_above_the_runs_and_below_the_api():
    assert violations({"runs/apply.py": "from kompany.mcp import admit"})
    assert violations({"org/approvals.py": "from kompany.mcp import admit"})
    assert violations({"mcp/admission.py": "from kompany.cli import main"})
    assert violations({"mcp/admission.py": "from kompany.catalog import tool_id\nfrom kompany.org import canonical_value"}) == []


def test_checker_keeps_the_mcp_layer_apart_from_the_runs_and_the_api():
    assert violations({"mcp/admission.py": "from kompany.runs import desired_agents"})
    assert violations({"mcp/admission.py": "from kompany import runs"})
    assert violations({"mcp/admission.py": "from ..runs.desired import selector"})
    assert violations({"mcp/admission.py": "from kompany.api import create_app"})
    assert violations({"api/routes.py": "from kompany.mcp import admit"})
    assert violations({"api/routes.py": "from ..mcp.admission import admit"})
    assert violations({"cli.py": "from kompany.mcp import admit\nfrom kompany.runs import apply_version"}) == []


def test_checker_puts_extensions_above_org_and_below_the_runs_and_apart_from_the_statute():
    assert violations({"org/approvals.py": "from kompany.extensions import desired_templates"})
    assert violations({"extensions/templates.py": "from kompany.runs import desired_agents"})
    assert violations({"extensions/templates.py": "from kompany.mcp import admit"})
    assert violations({"extensions/templates.py": "from kompany.org import approve"})
    assert violations({"extensions/bridge.py": "from kompany import org"})
    assert violations({"api/routes.py": "from kompany.extensions import desired_templates"})
    assert violations({"extensions/bridge.py": "from kompany.kagent import Sandboxes\nfrom kompany.catalog import Tool"}) == []
    assert violations({"runs/check.py": "from kompany.extensions import ask"}) == []
    assert violations({"mcp/sandbox.py": "from kompany.extensions import ask"}) == []


@pytest.mark.parametrize(
    "code",
    [
        "from kompany.kagent import HttpKagent",
        "from kompany.kagent import Sandboxes, render_template",
        "from kompany.kagent import Kagent",
        "from kompany.kagent import *",
        "from kompany.kagent.client import HttpKagent",
        "from kompany.kagent.sandbox_client import Sandboxes",
        "from ..kagent import HttpKagent",
        "import kompany.kagent",
        "from kompany import kagent",
    ],
)
def test_checker_keeps_the_mcp_layer_to_the_names_it_may_take_of_kagent(code):
    assert violations({"mcp/sandbox.py": code})


def test_checker_leaves_kagent_to_the_other_layers():
    assert violations({"mcp/sandbox.py": "from kompany.kagent import Sandboxes, render_policy"}) == []
    assert violations({"cli.py": "from kompany.kagent import HttpKagent"}) == []
    assert violations({"runs/apply.py": "from kompany.kagent import render_template"}) == []
