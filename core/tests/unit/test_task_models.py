from uuid import uuid4

import pytest
from pydantic import ValidationError

from kompany.tasks import PlanChanges, PlanConfirmation, Reason, Request, State, TaskDraft
from kompany.tasks.phases import after

PHASES = {"plan": True, "build": False, "ship": False}


def test_a_task_goes_through_the_phases_in_their_order():
    assert after(PHASES, "plan") == {"state": State.QUEUED, "phase_id": "build", "request": Request.PROCEED}
    assert after(PHASES, "build") == {"state": State.QUEUED, "phase_id": "ship", "request": Request.PROCEED}
    assert after(PHASES, "ship") == {"state": State.DONE, "request": None}


def test_what_follows_a_phase_that_is_gone_is_not_guessed():
    gone = {"state": State.FAILED, "code": Reason.PHASE_REMOVED, "request": Request.RETRY}
    assert after(PHASES, "review") == after({}, "plan") == gone


@pytest.mark.parametrize("extra", [{"phase_id": "plan"}, {"state": "done"}])
def test_a_draft_does_not_choose_where_the_task_is(extra):
    with pytest.raises(ValidationError):
        TaskDraft.model_validate({"title": "t", "agent_id": "dev"} | extra)


def test_a_decision_names_the_run_whose_plan_was_read():
    run_id = uuid4()
    assert PlanConfirmation.model_validate_json(f'{{"run_id": "{run_id}"}}') == PlanConfirmation(run_id=run_id, note=None)
    with pytest.raises(ValidationError, match="run_id"):
        PlanConfirmation.model_validate({"note": "go"})


def test_changes_say_what_to_change():
    for without in ({}, {"note": None}, {"note": ""}):
        with pytest.raises(ValidationError, match="note"):
            PlanChanges.model_validate({"run_id": uuid4()} | without)
