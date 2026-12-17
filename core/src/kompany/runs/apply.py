"""Applying an approved version: write its Agents to kagent, wait until kagent has prepared them, put it in force.

A failure is either definitive (kagent refuses an object, a condition says the spec cannot work, the tools cannot be
limited) and the version is rejected until the owner asks again, or it is only that kagent cannot be reached and the
attempt is postponed. The Agents are not rolled back when a version is rejected: the statute in force keeps the
revisions it recorded, and an Agent whose spec changed is simply prepared again the next time.
"""
import math
import random
from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import StrEnum
from uuid import UUID

from sqlalchemy import Engine

from kompany.config import KagentSettings
from kompany.kagent import AgentSpec, AgentState, Kagent, KagentError, KagentErrorCode, render
from kompany.org import approved_version, deployments
from kompany.runs.desired import AGENT_ANNOTATION, PHASE_ANNOTATION, desired_agents, selector

# Attempts after which kagent being unreachable is no longer a passing trouble: ten tries with the waits below span
# more than half an hour, which is longer than a restart of kagent or of its node.
MAX_ATTEMPTS = 10
# The wait grows from a few seconds, so a blip costs little, and stops at five minutes, so a long outage is still
# noticed within one sweep or two once kagent is back.
BACKOFF_BASE_SECONDS = 5
BACKOFF_CAP_SECONDS = 300
# A watch is never asked for less than a second: Kubernetes takes whole seconds and treats zero as "no limit".
MIN_WATCH_SECONDS = 1
# Nor for more than half a minute: between two watches the worker sees whether the version was replaced or the process
# asked to stop, so neither waits for the whole time kagent is given to get ready.
MAX_WATCH_SECONDS = 30
# Conditions that, once false for the generation written, say kagent will never run the Agent as specified.
REFUSAL_CONDITIONS = ("Accepted", "ResolvedRefs", "Compatible", "EgressPoliciesApplied")
READY_CONDITION = "Ready"


class Result(StrEnum):
    IN_FORCE = "in_force"
    REJECTED = "rejected"
    POSTPONED = "postponed"
    SUPERSEDED = "superseded"
    INTERRUPTED = "interrupted"


class DeploymentCode(StrEnum):
    """Why a version was rejected, besides what kagent itself answers (`kagent_refused`, `kagent_unreachable`)."""

    WARNING = "kagent_warning"
    NOT_READY = "kagent_not_ready"


@dataclass(frozen=True)
class Outcome:
    """What an attempt came to; `code` says why when it was rejected."""

    result: Result
    code: str | None = None


class _Rejection(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class _Superseded(Exception):
    """A newer approval replaced the version while it was being applied."""


class _Interrupted(Exception):
    """The process was asked to stop: the deployment stays `applying` for the next worker to take up."""


def backoff(attempts: int, uniform: Callable[[float, float], float] = random.uniform) -> float:
    """Seconds to wait after the `attempts`-th failed attempt: exponential, with full jitter.

    Spreading each wait over the whole range keeps workers that failed together from trying together again.
    """
    return uniform(0, min(BACKOFF_CAP_SECONDS, BACKOFF_BASE_SECONDS * 2 ** (attempts - 1)))


def apply_version(
    engine: Engine,
    kagent: Kagent,
    settings: KagentSettings,
    organization_id: UUID,
    version: int,
    now_fn: Callable[[], datetime],
    uniform: Callable[[float, float], float] = random.uniform,
    stopping: Callable[[], bool] = lambda: False,
) -> Outcome:
    """Bring a version whose deployment is `applying` into force, or say why it did not come.

    The caller holds the organization: nobody else works on it while this runs. When `stopping` turns true the wait
    ends and the deployment is left `applying`, as a crash would leave it, for the next worker to take up.
    """
    with engine.connect() as connection:
        document = approved_version(connection, organization_id, version).document
    specs = desired_agents(organization_id, document)
    try:
        states = _prepare(engine, kagent, settings, organization_id, version, specs, now_fn, stopping)
    except _Superseded:
        return Outcome(Result.SUPERSEDED)
    except _Interrupted:
        return Outcome(Result.INTERRUPTED)
    except _Rejection as rejection:
        return _reject(engine, organization_id, version, rejection.code, str(rejection), now_fn)
    except KagentError as error:
        if error.code == KagentErrorCode.REFUSED:
            return _reject(engine, organization_id, version, error.code, str(error), now_fn)
        return _retry_later(engine, organization_id, version, error, now_fn, uniform)
    revisions = [_recorded(spec, states[spec.name]) for spec in specs]
    with engine.begin() as connection:
        if not deployments.put_in_force(connection, organization_id, version, revisions, now_fn()):
            return Outcome(Result.SUPERSEDED)
    return Outcome(Result.IN_FORCE)


def _prepare(
    engine: Engine,
    kagent: Kagent,
    settings: KagentSettings,
    organization_id: UUID,
    version: int,
    specs: list[AgentSpec],
    now_fn: Callable[[], datetime],
    stopping: Callable[[], bool],
) -> dict[str, AgentState]:
    """Write the Agents, remove the others of the organization, and return the state of each once it is ready."""
    if not _is_current(engine, organization_id, version):
        raise _Superseded
    deadline = now_fn() + timedelta(seconds=settings.ready_timeout)
    labels = selector(organization_id)
    generations = {}
    for spec in specs:
        written = kagent.apply(render(spec, settings.namespace, settings.harness, settings.mcp_server))
        if written.generation is None:
            raise _Rejection(KagentErrorCode.REFUSED, "kagent answered an applied Agent without its generation")
        generations[spec.name] = written.generation
    for state in kagent.agents(labels).states:
        if state.name not in generations:
            kagent.delete(state.name)
    return _wait_until_ready(engine, kagent, organization_id, version, labels, generations, deadline, now_fn, stopping)


def _wait_until_ready(
    engine: Engine,
    kagent: Kagent,
    organization_id: UUID,
    version: int,
    labels: dict[str, str],
    generations: dict[str, int],
    deadline: datetime,
    now_fn: Callable[[], datetime],
    stopping: Callable[[], bool],
) -> dict[str, AgentState]:
    """List, then watch from the version of the list; list again when the watch ends or kagent forgot its version."""
    while True:
        listing = kagent.agents(labels)
        states = {state.name: state for state in listing.states if state.name in generations}
        if _all_ready(states, generations):
            return states
        if not _is_current(engine, organization_id, version):
            raise _Superseded
        if stopping():
            raise _Interrupted
        remaining = (deadline - now_fn()).total_seconds()
        if remaining <= 0:
            raise _Rejection(DeploymentCode.NOT_READY, _not_ready(states, generations))
        seconds = min(MAX_WATCH_SECONDS, max(MIN_WATCH_SECONDS, math.ceil(remaining)))
        try:
            with closing(kagent.watch(labels, listing.resource_version, seconds)) as events:
                for state in events:
                    if state.name in generations:
                        states[state.name] = state
                        if _all_ready(states, generations):
                            return states
        except KagentError as error:
            if error.code != KagentErrorCode.EXPIRED:
                raise


def _all_ready(states: dict[str, AgentState], generations: dict[str, int]) -> bool:
    """Whether every Agent is ready; raises `_Rejection` as soon as one is seen to be refused or unable to limit tools.

    A state that has not observed the generation written says nothing yet: its conditions may belong to the spec
    before.
    """
    for name, generation in generations.items():
        state = states.get(name)
        if state is not None and _observed(state, generation):
            _require_accepted(state)
    return all(name in states and _ready(states[name], generations[name]) for name in generations)


def _observed(state: AgentState, generation: int) -> bool:
    return state.observed_generation is not None and state.observed_generation >= generation


def _require_accepted(state: AgentState) -> None:
    for kind, status, reason, message in state.conditions:
        if kind in REFUSAL_CONDITIONS and status == "False":
            raise _Rejection(KagentErrorCode.REFUSED, _describe((kind, status, reason, message)))
    if state.warnings:
        # A harness that cannot limit the tools exposes the whole server: such a version is never in force.
        raise _Rejection(DeploymentCode.WARNING, "; ".join(state.warnings))


def _ready(state: AgentState, generation: int) -> bool:
    return (
        _observed(state, generation)
        and state.latest_successful_revision is not None
        and state.latest_successful_revision == state.desired_revision
        and any(kind == READY_CONDITION and status == "True" for kind, status, _, _ in state.conditions)
        and not state.warnings
    )


def _not_ready(states: dict[str, AgentState], generations: dict[str, int]) -> str:
    name = next(name for name in generations if name not in states or not _ready(states[name], generations[name]))
    ready = next((c for c in states[name].conditions if c[0] == READY_CONDITION), None) if name in states else None
    detail = _describe(ready) if ready else "kagent reports no Ready condition"
    return f"{name} was not ready in time: {detail}"


def _describe(condition: tuple[str, str, str | None, str | None]) -> str:
    kind, status, reason, message = condition
    head = f"{kind} is {status}" + (f" ({reason})" if reason else "")
    return f"{head}: {message}" if message else head


def _recorded(spec: AgentSpec, state: AgentState) -> deployments.RecordedRevision:
    return deployments.RecordedRevision(
        agent_id=spec.annotations[AGENT_ANNOTATION],
        phase_id=spec.annotations[PHASE_ANNOTATION],
        kagent_name=spec.name,
        revision=state.latest_successful_revision,
        tools={"free": list(spec.free_tools), "approval": list(spec.approval_tools)},
    )


def _is_current(engine: Engine, organization_id: UUID, version: int) -> bool:
    with engine.connect() as connection:
        return deployments.is_current(connection, organization_id, version)


def _reject(
    engine: Engine, organization_id: UUID, version: int, code: str, message: str, now_fn: Callable[[], datetime]
) -> Outcome:
    with engine.begin() as connection:
        if not deployments.reject(connection, organization_id, version, code, message, now_fn()):
            return Outcome(Result.SUPERSEDED)
    return Outcome(Result.REJECTED, code)


def _retry_later(
    engine: Engine,
    organization_id: UUID,
    version: int,
    error: KagentError,
    now_fn: Callable[[], datetime],
    uniform: Callable[[float, float], float],
) -> Outcome:
    with engine.connect() as connection:
        attempts = deployments.deployment(connection, organization_id, version).attempts
    if attempts >= MAX_ATTEMPTS:
        message = f"{error} (after {attempts} attempts)"
        return _reject(engine, organization_id, version, KagentErrorCode.UNREACHABLE, message, now_fn)
    now = now_fn()
    with engine.begin() as connection:
        if not deployments.postpone(
            connection, organization_id, version, now, now + timedelta(seconds=backoff(attempts, uniform))
        ):
            return Outcome(Result.SUPERSEDED)
    return Outcome(Result.POSTPONED, KagentErrorCode.UNREACHABLE)
