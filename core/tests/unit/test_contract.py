import json
from pathlib import Path

from kompany.api import openapi_schema
from kompany.cli import main

CONTRACT = Path(__file__).parents[2] / "openapi.json"


def test_published_contract_matches_the_generated_schema():
    """Regenerate on purpose with `kompany openapi > core/openapi.json` when the API changes."""
    assert json.loads(CONTRACT.read_text()) == json.loads(json.dumps(openapi_schema()))


def test_openapi_command_prints_the_published_file(capsys):
    assert main(["openapi"], {}) == 0
    assert capsys.readouterr().out == CONTRACT.read_text()


def test_every_route_lives_under_the_versioned_prefix():
    assert all(path.startswith("/api/v1/") for path in openapi_schema()["paths"])
