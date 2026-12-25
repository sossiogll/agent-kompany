"""The runs: which task starts next, and what becomes of a task when its run ends."""
from collections.abc import Sequence
from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import Connection, Row, and_, case, exists, func, insert, select, text, update

from kompany import ledger
from kompany.ledger.chain import canonical_hash
from kompany.org.deployments import IN_FORCE
from kompany.org.organization import require_aware
from kompany.storage.tables import agent, phase, policy, policy_deployment, run, task
from kompany.tasks.models import Limits, Outcome, Reason, Request, Run, State
from kompany.tasks.phases import after, confirmations

STARTED_KIND = "tasks.run_started"
FINISHED_KIND = "tasks.run_finished"
# Serializes the starts of the whole installation: two workers would otherwise count the same runs and both start one.
START_LOCK_KEY = 0x4B4F4D50_52554E53
REMOVED = (Reason.AGENT_REMOVED, Reason.PHASE_REMOVED)


def start_next(connection: Connection, limits: Limits, now: datetime) -> Run | None:
    """Start the run of the next task that can have one, or return None; the run is saved before anything is asked of
    the agent.

    What was already begun goes before the new tasks, and within each the longest waiting comes first. On the way every
    task of the queue gets the reason that blocks it, or loses the one it had, and a task whose agent or phase is no
    longer in the statute fails.
    """
    require_aware(now)
    connection.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": START_LOCK_KEY})
    queue = _queue(connection, limits)
    for waiting in queue:
        if waiting.reason in REMOVED:
            _update_queued(connection, waiting.id, state=State.FAILED, code=waiting.reason, state_since=now)
        elif waiting.reason != waiting.code:
            _update_queued(connection, waiting.id, code=waiting.reason)
    running = connection.execute(select(func.count()).where(run.c.outcome.is_(None))).scalar_one()
    if running >= limits.concurrent_runs:
        return None
    for waiting in queue:
        if waiting.reason is None and not waiting.busy:
            started = _start(connection, waiting, now)
            if started is not None:
                return started
    return None


def request_stop(connection: Connection, task_id: UUID, code: Reason) -> bool:
    """Ask the run of a task to stop; False when it has none, or was already asked. It is the run that ends the task."""
    asked = connection.execute(
        update(run).where(run.c.task_id == task_id, run.c.outcome.is_(None), run.c.stop_code.is_(None)).values(stop_code=code)
    )
    return asked.rowcount == 1


def finish_run(
    connection: Connection, run_id: UUID, outcome: Outcome, now: datetime, code: str | None = None, result: str | None = None
) -> bool:
    """Close a run and move its task on; False when the run was closed before, and then nothing changes.

    `code` goes with a failure and `result` with a completion. A run that was asked to stop ends as stopped however it
    really ended: the person who stopped it must not see the task go on by itself. What it had written is kept.
    """
    require_aware(now)
    # The task first, as everywhere: a stop asked meanwhile is either seen here or comes when the run is over.
    held = connection.execute(
        select(task.c.id, task.c.phase_id).join(run, run.c.task_id == task.c.id).where(run.c.id == run_id).with_for_update(of=task)
    ).one()
    asked = connection.execute(select(run.c.stop_code).where(run.c.id == run_id, run.c.outcome.is_(None))).first()
    if asked is None:
        return False
    if asked.stop_code is not None:
        outcome, code = Outcome.STOPPED, asked.stop_code
    elif outcome is Outcome.STOPPED:
        raise ValueError("a run stops only when it was asked to")
    elif outcome is Outcome.TIMED_OUT:
        code = Reason.TIMED_OUT
    closed = connection.execute(
        update(run)
        .where(run.c.id == run_id, run.c.outcome.is_(None))
        .values(outcome=outcome, code=code, result=result, finished_at=now)
        .returning(run)
    ).one()
    if outcome is Outcome.STOPPED:
        place = {"state": State.STOPPED, "code": code, "request": Request.RESUME}
    elif outcome is not Outcome.COMPLETED:
        place = {"state": State.FAILED, "code": code, "request": Request.RETRY}
    else:
        phases = confirmations(connection, closed.organization_id)
        if phases.get(held.phase_id):
            place = {"state": State.AWAITING_CONFIRMATION, "request": None, "plan_run_id": run_id}
        else:
            place = after(phases, held.phase_id)
    connection.execute(update(task).where(task.c.id == held.id).values(**{"note": None, "state_since": now} | place))
    _record(connection, FINISHED_KIND, closed, outcome=outcome, code=code, result_hash=result and canonical_hash({"result": result}))
    return True


def _queue(connection: Connection, limits: Limits) -> Sequence[Row]:
    """The queue in its order, each task with what blocks it now, whether its agent is busy, and the statute approved.

    Nothing starts while the approved statute is not in force yet: kagent has not prepared its agents.
    """
    plans = task.alias("plans")
    waiting_plans = (
        select(func.count())
        .where(
            plans.c.organization_id == task.c.organization_id,
            plans.c.agent_id == task.c.agent_id,
            plans.c.state == State.AWAITING_CONFIRMATION,
        )
        .scalar_subquery()
    )
    reason = case(
        (policy_deployment.c.version.is_(None), Reason.STATUTE_NOT_IN_FORCE),
        (agent.c.id.is_(None), Reason.AGENT_REMOVED),
        (phase.c.id.is_(None), Reason.PHASE_REMOVED),
        (and_(task.c.request == Request.BEGIN, waiting_plans >= limits.waiting_plans), Reason.PLANS_WAITING),
    )
    busy = exists().where(
        run.c.organization_id == task.c.organization_id, run.c.agent_id == task.c.agent_id, run.c.outcome.is_(None)
    )
    return connection.execute(
        select(task.c.id, task.c.code, policy.c.version, reason.label("reason"), busy.label("busy"))
        .select_from(
            task.outerjoin(policy, policy.c.organization_id == task.c.organization_id)
            .outerjoin(
                policy_deployment,
                and_(
                    policy_deployment.c.organization_id == policy.c.organization_id,
                    policy_deployment.c.version == policy.c.version,
                    policy_deployment.c.state == IN_FORCE,
                ),
            )
            .outerjoin(agent, and_(agent.c.organization_id == task.c.organization_id, agent.c.id == task.c.agent_id))
            .outerjoin(phase, and_(phase.c.organization_id == task.c.organization_id, phase.c.id == task.c.phase_id))
        )
        .where(task.c.state == State.QUEUED)
        .order_by(task.c.request == Request.BEGIN, task.c.state_since, task.c.id)
    ).all()


def _start(connection: Connection, waiting: Row, now: datetime) -> Run | None:
    """The run of a queued task; None when a person stopped the task since the queue was read."""
    begun = _update_queued(connection, waiting.id, state=State.WORKING, state_since=now)
    if begun is None:
        return None
    started = Run(
        id=uuid4(),
        task_id=begun.id,
        organization_id=begun.organization_id,
        agent_id=begun.agent_id,
        phase_id=begun.phase_id,
        statute_version=waiting.version,
        request=begun.request,
        note=begun.note,
        started_at=now,
    )
    connection.execute(insert(run).values(**vars(started)))
    _record(
        connection,
        STARTED_KIND,
        started,
        agent_id=started.agent_id,
        phase_id=started.phase_id,
        statute_version=started.statute_version,
        request=started.request,
    )
    return started


def _update_queued(connection: Connection, task_id: UUID, **values: object) -> Row | None:
    return connection.execute(
        update(task).where(task.c.id == task_id, task.c.state == State.QUEUED).values(**values).returning(task)
    ).first()


def _record(connection: Connection, kind: str, of: Run | Row, **data: object) -> None:
    ledger.append(
        connection,
        kind,
        {"organization_id": str(of.organization_id), "task_id": str(of.task_id), "run_id": str(of.id), **data},
    )
