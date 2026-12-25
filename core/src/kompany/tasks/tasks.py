"""What people do with a task.

Every move is an UPDATE conditional on the state it starts from: of two people, or a person and the core, one wins and
the other learns it. Whoever touches both a task and its run takes the row of the task first.
"""
from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import Connection, Row, insert, select, update

from kompany import ledger
from kompany.ledger.chain import canonical_hash
from kompany.org.organization import require_aware, require_organization
from kompany.storage.tables import agent, task
from kompany.tasks.errors import ErrorCode, TaskError
from kompany.tasks.models import PlanChanges, PlanConfirmation, Reason, Request, State, Task, TaskDraft
from kompany.tasks.phases import after, confirmations
from kompany.tasks.runs import request_stop

CREATED_KIND = "tasks.task_created"
STARTED_KIND = "tasks.task_started"
CONFIRMED_KIND = "tasks.plan_confirmed"
CHANGES_KIND = "tasks.plan_changes_requested"
STOPPED_KIND = "tasks.task_stopped"
RESUMED_KIND = "tasks.task_resumed"
RETRIED_KIND = "tasks.task_retried"


def create_task(connection: Connection, organization_id: UUID, draft: TaskDraft, created_by: UUID, now: datetime) -> Task:
    require_aware(now)
    require_organization(connection, organization_id)
    known = select(agent.c.id).where(agent.c.organization_id == organization_id, agent.c.id == draft.agent_id)
    if connection.execute(known).first() is None:
        raise TaskError(ErrorCode.UNKNOWN_AGENT, f"the statute has no agent {draft.agent_id!r}")
    row = connection.execute(
        insert(task)
        .values(
            id=uuid4(),
            organization_id=organization_id,
            **draft.model_dump(),
            state=State.BACKLOG,
            state_since=now,
            request=Request.BEGIN,
            created_by=created_by,
            created_at=now,
        )
        .returning(task)
    ).one()
    text_hash = canonical_hash({"title": draft.title, "description": draft.description})
    _record(connection, CREATED_KIND, row, created_by, agent_id=draft.agent_id, text_hash=text_hash)
    return _task(row)


def get_task(connection: Connection, organization_id: UUID, task_id: UUID) -> Task:
    row = connection.execute(_one(organization_id, task_id)).first()
    if row is None:
        raise _unknown(task_id)
    return _task(row)


def start_task(connection: Connection, organization_id: UUID, task_id: UUID, started_by: UUID, now: datetime) -> Task:
    """Queue a task of the backlog for the first phase."""
    first = next(iter(confirmations(connection, organization_id)), None)
    if first is None:
        raise TaskError(ErrorCode.NO_PHASE, "the statute has no phase to work in")
    row = _leave(connection, organization_id, task_id, State.BACKLOG, now, state=State.QUEUED, phase_id=first)
    _record(connection, STARTED_KIND, row, started_by)
    return _task(row)


def confirm_plan(
    connection: Connection, organization_id: UUID, task_id: UUID, confirmation: PlanConfirmation, confirmed_by: UUID, now: datetime
) -> Task:
    """Go on from the plan that was read; the note goes with the task to its next phase."""
    found = get_task(connection, organization_id, task_id)
    # A task that moved since this read has another plan waiting, or none: the move below then refuses.
    place = after(confirmations(connection, organization_id), found.phase_id)
    note = confirmation.note if place["request"] == Request.PROCEED else None
    row = _leave_plan(connection, organization_id, task_id, confirmation.run_id, now, note=note, **place)
    _record_plan(connection, CONFIRMED_KIND, row, confirmation, confirmed_by)
    return _task(row)


def ask_changes(
    connection: Connection, organization_id: UUID, task_id: UUID, changes: PlanChanges, asked_by: UUID, now: datetime
) -> Task:
    """Send the plan that was read back to its agent, with what to change."""
    values = {"state": State.QUEUED, "request": Request.REVISE, "note": changes.note}
    row = _leave_plan(connection, organization_id, task_id, changes.run_id, now, **values)
    _record_plan(connection, CHANGES_KIND, row, changes, asked_by)
    return _task(row)


def stop_task(connection: Connection, organization_id: UUID, task_id: UUID, stopped_by: UUID, now: datetime) -> Task:
    """Stop a task: at once if it is in the queue, otherwise by asking its run to stop, which the task then waits for."""
    # The row is held until the end: the queue cannot start the task, nor its run finish, between the look and the stop.
    row = connection.execute(_one(organization_id, task_id).with_for_update()).first()
    if row is None:
        raise _unknown(task_id)
    if row.state == State.QUEUED:
        values = {"state": State.STOPPED, "code": Reason.STOPPED_BY_PERSON}
        row = _leave(connection, organization_id, task_id, State.QUEUED, now, **values)
    elif row.state != State.WORKING:
        raise _wrong_state(_task(row), State.WORKING)
    elif not request_stop(connection, task_id, Reason.STOPPED_BY_PERSON):
        raise TaskError(ErrorCode.WRONG_STATE, "the task is already being stopped")
    _record(connection, STOPPED_KIND, row, stopped_by)
    return _task(row)


def resume_task(connection: Connection, organization_id: UUID, task_id: UUID, resumed_by: UUID, now: datetime) -> Task:
    row = _leave(connection, organization_id, task_id, State.STOPPED, now, state=State.QUEUED)
    _record(connection, RESUMED_KIND, row, resumed_by)
    return _task(row)


def retry_task(connection: Connection, organization_id: UUID, task_id: UUID, retried_by: UUID, now: datetime) -> Task:
    row = _leave(connection, organization_id, task_id, State.FAILED, now, state=State.QUEUED)
    _record(connection, RETRIED_KIND, row, retried_by)
    return _task(row)


def _leave(
    connection: Connection, organization_id: UUID, task_id: UUID, expected: State, now: datetime, *conditions: Any, **values: Any
) -> Row:
    """Move the task out of `expected`; the code of the state it leaves goes, unless `values` brings another."""
    require_aware(now)
    row = connection.execute(
        update(task)
        .where(task.c.organization_id == organization_id, task.c.id == task_id, task.c.state == expected, *conditions)
        .values(**{"code": None, "state_since": now} | values)
        .returning(task)
    ).first()
    if row is None:
        found = get_task(connection, organization_id, task_id)
        if found.state == expected:
            raise TaskError(ErrorCode.STALE_PLAN, "the plan that was read is not the one that waits")
        raise _wrong_state(found, expected)
    return row


def _leave_plan(
    connection: Connection, organization_id: UUID, task_id: UUID, run_id: UUID, now: datetime, **values: Any
) -> Row:
    read = task.c.plan_run_id == run_id
    return _leave(
        connection, organization_id, task_id, State.AWAITING_CONFIRMATION, now, read, plan_run_id=None, **values
    )


def _one(organization_id: UUID, task_id: UUID) -> Any:
    return select(task).where(task.c.organization_id == organization_id, task.c.id == task_id)


def _task(row: Row) -> Task:
    return Task(**row._mapping)


def _record(connection: Connection, kind: str, row: Row, by: UUID, **data: Any) -> None:
    ledger.append(
        connection, kind, {"organization_id": str(row.organization_id), "task_id": str(row.id), "by": str(by), **data}
    )


def _record_plan(
    connection: Connection, kind: str, row: Row, decision: PlanConfirmation | PlanChanges, by: UUID
) -> None:
    note_hash = None if decision.note is None else canonical_hash({"note": decision.note})
    _record(connection, kind, row, by, run_id=str(decision.run_id), note_hash=note_hash)


def _unknown(task_id: UUID) -> TaskError:
    return TaskError(ErrorCode.UNKNOWN_TASK, f"the organization has no task {task_id}")


def _wrong_state(found: Task, expected: State) -> TaskError:
    return TaskError(ErrorCode.WRONG_STATE, f"the task is {found.state}, not {expected}")
