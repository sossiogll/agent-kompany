import copy

import pytest

MINIMAL = {
    "schema": 1,
    "mission": "Keep the files tidy",
    "extensions": {},
    "phases": [],
    "agents": [],
    "actions": {},
    "budget": {"currency": "EUR", "monthly": 30, "unknown_cost": "stop"},
    "approver": "owner",
    "goals": [],
}

# The example of ADR 0002.
ADR_EXAMPLE = {
    "schema": 1,
    "mission": "Testo in markdown, al più 4000 caratteri: apre il prompt di ogni giro.",
    "phases": [
        {"id": "analysis", "name": "Analisi", "plan_confirmation": True},
        {"id": "delivery", "name": "Consegna", "plan_confirmation": False},
    ],
    "agents": [
        {
            "id": "dev",
            "name": "Sviluppatore",
            "role": "Testo libero: chi è e come lavora.",
            "reports_to": None,
            "model": "default-model-config",
            "tools": {
                "analysis": ["github.get_issue", "github.count_open_issues"],
                "delivery": ["github.get_issue", "github.create_pull_request"],
            },
        }
    ],
    "actions": {
        "github.get_issue": {"class": "free"},
        "github.count_open_issues": {"class": "free"},
        "github.create_pull_request": {
            "class": "approval",
            "caps": [{"max": 5, "per": "day"}],
            "arguments": {"repository": {"one_of": ["sossiogll/agent-kompany"]}},
        },
    },
    "extensions": {"github": "1.2.0"},
    "budget": {"currency": "EUR", "monthly": 30, "unknown_cost": "stop"},
    "approver": "owner",
    "goals": [
        {
            "id": "issue-aperte",
            "title": "Meno di 10 issue aperte",
            "target": {"max": 10},
            "measure": {"phase": "analysis", "tool": "github.count_open_issues"},
            "responsible": "dev",
            "for": ["dev"],
            "cadence": {"every": "week", "day": "mon"},
            "state": "active",
        }
    ],
}


@pytest.fixture
def minimal() -> dict:
    return copy.deepcopy(MINIMAL)


@pytest.fixture
def adr_example() -> dict:
    return copy.deepcopy(ADR_EXAMPLE)
