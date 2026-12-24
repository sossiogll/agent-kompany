import copy
import json
import os
import secrets
from pathlib import Path

import pytest
from extension import definitions
from trial import Company, Kubernetes, Owner

EXTENSION = "probe"
GRANTED = ("echo", "credential", "fetch", "search", "together")


@pytest.fixture(scope="session")
def kubernetes():
    return Kubernetes()


@pytest.fixture(scope="session")
def owner(kubernetes):
    return Owner(kubernetes)


@pytest.fixture(scope="session")
def manifest():
    image = os.environ["EXTENSION_IMAGE"]
    return {
        "schema": 1,
        "name": EXTENSION,
        # A new image is a new version, as it is for a real extension.
        "version": f"1.0.0-{image[-12:]}",
        "image": image,
        "transport": "stdio",
        "command": ["/usr/local/bin/python", "/probe/extension.py"],
        "env": {"TOKEN": "placeholder"},
        "egress": [
            {
                "origin": "http://origin.trial.svc.cluster.local:8080",
                "credential": {"name": "token", "header": "Authorization", "prefix": "Bearer "},
            }
        ],
        "limits": {"timeout_seconds": 20, "max_response_bytes": 65536},
        "tools": [
            {
                "name": each["name"],
                "effect": "read",
                "audience": "agent",
                "description": each["description"],
                "input_schema": each["inputSchema"],
            }
            for each in definitions()
        ],
    }


@pytest.fixture(scope="session")
def github():
    """The manifest of GitHub's own server, which is asked for its tools and nothing else: there is no token here."""
    image = os.environ["GITHUB_IMAGE"]
    document = json.loads(Path("github.json").read_text())
    return document | {"image": image, "version": f"{document['version']}-{image[-12:]}"}


def statute(
    version: str, granted: tuple[str, ...] = GRANTED, caps: dict[str, int] | None = None, extension: str = EXTENSION
) -> dict:
    """One agent with `granted`; `caps` limits a tool to a number of calls each hour."""
    actions = {f"{extension}.{tool}": {"class": "free"} for tool in granted}
    for tool, most in (caps or {}).items():
        actions[f"{extension}.{tool}"]["caps"] = [{"max": most, "per": "hour"}]
    return copy.deepcopy(
        {
            "schema": 1,
            "mission": "Try Kompany on a real kagent",
            "extensions": {extension: version},
            "phases": [{"id": "work", "name": "Work", "plan_confirmation": False}],
            "agents": [
                {
                    "id": "scout",
                    "name": "Scout",
                    "role": "Follows the script",
                    "reports_to": None,
                    "model": "fake-model",
                    "tools": {"work": sorted(actions)},
                }
            ],
            "actions": actions,
            "budget": {"currency": "EUR", "monthly": 1, "unknown_cost": "stop"},
            "approver": "owner",
            "goals": [],
        }
    )


@pytest.fixture(scope="session")
def credential():
    """In two halves: the whole must be found nowhere in a sandbox."""
    return "trial-credential-", secrets.token_hex(16)


@pytest.fixture(scope="session")
def make_company(owner, kubernetes, manifest, credential):
    owner.register(manifest)

    def make(name: str) -> Company:
        company = Company(owner, name)
        # Whoever installs writes the credential, before the version that needs it is approved.
        kubernetes.create_secret(company.secret_name(EXTENSION), {"token": "".join(credential)})
        return company

    return make


@pytest.fixture(scope="session")
def scout(make_company, manifest):
    """An agent with every tool but `never`."""
    company = make_company("Trial")
    company.approve(statute(manifest["version"]))
    return company.agent(company.deployed(), "scout")
