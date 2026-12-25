"""Where a task goes when a phase is over, in the phases of the statute approved now."""
from typing import Any
from uuid import UUID

from sqlalchemy import Connection, select

from kompany.storage.tables import phase
from kompany.tasks.models import Reason, Request, State


def confirmations(connection: Connection, organization_id: UUID) -> dict[str, bool]:
    """The phases in their order, each with whether a person confirms its plan; read at once, so they agree."""
    rows = connection.execute(
        select(phase.c.id, phase.c.plan_confirmation)
        .where(phase.c.organization_id == organization_id)
        .order_by(phase.c.position)
    )
    return {row.id: row.plan_confirmation for row in rows}


def after(phases: dict[str, bool], phase_id: str) -> dict[str, Any]:
    """What becomes of a task that is through with `phase_id`: the next phase, the end, or a failure when the statute no
    longer has that phase, because what comes after it is then unknown."""
    order = list(phases)
    if phase_id not in order:
        return {"state": State.FAILED, "code": Reason.PHASE_REMOVED, "request": Request.RETRY}
    following = order[order.index(phase_id) + 1 :]
    if not following:
        return {"state": State.DONE, "request": None}
    return {"state": State.QUEUED, "phase_id": following[0], "request": Request.PROCEED}
