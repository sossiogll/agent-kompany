"""What a task and a run are, and what a person writes about them, as strict models.

The limits are the database's own, repeated here so that a value is refused before it is asked; the tests keep the two
sides in agreement.
"""
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Annotated
from uuid import UUID

from pydantic import StringConstraints

from kompany.org.document import ObjectId, Part
from kompany.storage.text import NO_NUL

MAX_TITLE_LENGTH = 200
MAX_DESCRIPTION_LENGTH = 20_000
MAX_NOTE_LENGTH = 4000

Note = Annotated[str, StringConstraints(min_length=1, max_length=MAX_NOTE_LENGTH, pattern=NO_NUL)]


class State(StrEnum):
    BACKLOG = "backlog"
    QUEUED = "queued"
    WORKING = "working"
    AWAITING_CONFIRMATION = "awaiting_confirmation"
    STOPPED = "stopped"
    FAILED = "failed"
    DONE = "done"


class Request(StrEnum):
    """What a run is asked: to begin the task, to go on to a new phase, to change its plan as the note says, to resume
    after a stop, or to try again after a failure."""

    BEGIN = "begin"
    PROCEED = "proceed"
    REVISE = "revise"
    RESUME = "resume"
    RETRY = "retry"


class Outcome(StrEnum):
    COMPLETED = "completed"
    FAILED = "failed"
    STOPPED = "stopped"
    TIMED_OUT = "timed_out"


class Reason(StrEnum):
    """Why a task is blocked in the queue, stopped or failed; a run that fails brings its own code besides these."""

    STATUTE_NOT_IN_FORCE = "statute_not_in_force"
    PLANS_WAITING = "plans_waiting"
    AGENT_REMOVED = "agent_removed"
    PHASE_REMOVED = "phase_removed"
    STOPPED_BY_PERSON = "stopped_by_person"
    TIMED_OUT = "timed_out"


class TaskDraft(Part):
    title: Annotated[str, StringConstraints(min_length=1, max_length=MAX_TITLE_LENGTH, pattern=NO_NUL)]
    description: Annotated[str, StringConstraints(max_length=MAX_DESCRIPTION_LENGTH, pattern=NO_NUL)] = ""
    agent_id: ObjectId


class PlanConfirmation(Part):
    """`run_id` is the run whose plan was read."""

    run_id: UUID
    note: Note | None = None


class PlanChanges(Part):
    run_id: UUID
    note: Note


@dataclass(frozen=True)
class Limits:
    """What the installation allows: runs at the same time, and plans of one agent waiting for a person."""

    concurrent_runs: int
    waiting_plans: int


@dataclass(frozen=True)
class Task:
    """`request` and `note` are what the next run is asked, or the one that is working; `plan_run_id` is the run whose
    plan waits for a person."""

    id: UUID
    organization_id: UUID
    title: str
    description: str
    agent_id: str
    phase_id: str | None
    state: str
    state_since: datetime
    code: str | None
    request: str | None
    note: str | None
    plan_run_id: UUID | None
    created_by: UUID
    created_at: datetime


@dataclass(frozen=True)
class Run:
    id: UUID
    task_id: UUID
    organization_id: UUID
    agent_id: str
    phase_id: str
    statute_version: int
    request: str
    note: str | None
    started_at: datetime
