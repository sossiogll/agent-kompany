import ast
from collections.abc import Iterator
from pathlib import Path

PACKAGE = "kompany"
SOURCE = Path(__file__).parents[2] / "src" / PACKAGE

# A module may import its own layer or a lower one, never a higher one.
LAYERS = ("config", "storage", "ledger", "cli")

# Only psycopg is allowed: tests must hit the same engine as production.
FORBIDDEN_DRIVERS = {
    "sqlite3", "aiosqlite", "psycopg2", "asyncpg", "pg8000", "pymysql", "MySQLdb", "oracledb", "cx_Oracle", "pyodbc",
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
        for imported in _imports(ast.parse(code), package):
            if imported[0] in FORBIDDEN_DRIVERS:
                found.append(f"{path}: imports forbidden driver {imported[0]}")
            if imported[0] == PACKAGE and len(imported) > 1:
                target = imported[1]
                if target not in LAYERS:
                    found.append(f"{path}: imports unknown module {target!r}")
                elif LAYERS.index(target) > LAYERS.index(layer):
                    found.append(f"{path}: {layer} imports the higher layer {target}")
    return found


def _read_package() -> dict[str, str]:
    return {
        str(path.relative_to(SOURCE)): path.read_text()
        for path in SOURCE.rglob("*.py")
        if "migrations" not in path.relative_to(SOURCE).parts
    }


def test_package_respects_layers_and_drivers():
    sources = _read_package()
    assert {"config.py", "cli.py", "ledger/log.py", "storage/tables.py"} <= sources.keys()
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
    assert violations({"api.py": ""})
