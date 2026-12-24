"""Applying an approved version: write its Agents, and the sandbox templates and egress policies of its extensions, to
kagent, wait until kagent has prepared them, check in a sandbox that each extension offers the tools approved, put it in
force.

A failure is either definitive (kagent refuses an object, a condition says the spec cannot work, the tools cannot be
limited, an origin is not allowed, kagent's API is open, an extension fails its check) and the version is rejected until
the owner asks again, or it is only that kagent cannot be reached and the attempt is postponed. Nothing is rolled back
when a version is rejected: the statute in force keeps the revisions it recorded, an Agent whose spec changed is simply
prepared again the next time, and the templates of a version that did not come stay until a later one is in force and
does not use them.
"""
import logging
import math
import random
from collections.abc import Callable, Mapping
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import StrEnum
from typing import Protocol
from uuid import UUID

from sqlalchemy import Engine

from kompany.catalog import CatalogError, ExtensionVersion, check_origin, get_version
from kompany.catalog import ErrorCode as CatalogCode
from kompany.config import ExtensionSettings, KagentSettings, internal_origin_service
from kompany.extensions import EXTENSION_ANNOTATION, VERSION_ANNOTATION, desired_templates
from kompany.kagent import (
    AgentSpec,
    Kagent,
    KagentError,
    KagentErrorCode,
    ObjectKind,
    ObjectState,
    Sandboxes,
    TemplateSpec,
    render,
    render_policy,
    render_template,
    selector,
)
from kompany.org import approved_version, deployments
from kompany.runs.check import check_extension
from kompany.runs.desired import AGENT_ANNOTATION, PHASE_ANNOTATION, desired_agents
from kompany.runs.rejection import DeploymentCode, Rejection

logger = logging.getLogger(__name__)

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
EGRESS_CONDITION = "EgressPoliciesApplied"
# Why a template's policy will never be applied; any other reason may pass by waiting, as when kagent sees the template
# before the policy written just ahead of it.
EGRESS_REFUSALS = ("InvalidEgressPolicy", "EgressGrantConflict")
# A Service of this type is only a name for another one.
EXTERNAL_NAME = "ExternalName"
# What kagent says to a version it cannot prepare is definitive; so is its API answering without a credential.
DEFINITIVE = (KagentErrorCode.REFUSED, KagentErrorCode.OPEN)


class Result(StrEnum):
    IN_FORCE = "in_force"
    REJECTED = "rejected"
    POSTPONED = "postponed"
    SUPERSEDED = "superseded"
    INTERRUPTED = "interrupted"


@dataclass(frozen=True)
class Outcome:
    """What an attempt came to; `code` says why when it was rejected."""

    result: Result
    code: str | None = None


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
    sandboxes: Sandboxes,
    settings: KagentSettings,
    require_closed: Callable[[], None],
    organization_id: UUID,
    version: int,
    now_fn: Callable[[], datetime],
    uniform: Callable[[float, float], float] = random.uniform,
    stopping: Callable[[], bool] = lambda: False,
) -> Outcome:
    """Bring a version whose deployment is `applying` into force, or say why it did not come.

    The caller holds the organization: nobody else works on it while this runs. `require_closed` is the check that
    kagent's API refuses a call without a credential, made before anything is written. When `stopping` turns true the
    wait ends and the deployment is left `applying`, as a crash would leave it, for the next worker to take up.
    """
    with engine.connect() as connection:
        document = approved_version(connection, organization_id, version).document
        pinned = [get_version(connection, name, number) for name, number in sorted(document["extensions"].items())]
    agents = desired_agents(organization_id, document)
    templates = desired_templates(organization_id, pinned)
    try:
        states = _prepare(
            engine, kagent, settings, require_closed, organization_id, version, agents, templates, now_fn, stopping
        )
        extensions = _check_extensions(engine, sandboxes, organization_id, version, templates, pinned, stopping)
    except _Superseded:
        return Outcome(Result.SUPERSEDED)
    except _Interrupted:
        return Outcome(Result.INTERRUPTED)
    except Rejection as rejection:
        return _reject(engine, organization_id, version, rejection.code, str(rejection), now_fn)
    except KagentError as error:
        if error.code in DEFINITIVE:
            return _reject(engine, organization_id, version, error.code, str(error), now_fn)
        return _retry_later(engine, organization_id, version, error, now_fn, uniform)
    revisions = [_recorded(spec, states[spec.name]) for spec in agents]
    with engine.begin() as connection:
        if not deployments.put_in_force(connection, organization_id, version, revisions, extensions, now_fn()):
            return Outcome(Result.SUPERSEDED)
    _remove_unused(kagent, organization_id, version, templates)
    return Outcome(Result.IN_FORCE)


def _prepare(
    engine: Engine,
    kagent: Kagent,
    settings: KagentSettings,
    require_closed: Callable[[], None],
    organization_id: UUID,
    version: int,
    agents: list[AgentSpec],
    templates: list[TemplateSpec],
    now_fn: Callable[[], datetime],
    stopping: Callable[[], bool],
) -> dict[str, ObjectState]:
    """Write the policies, the templates and the Agents, remove the Agents of the organization that are not wanted, and
    return the state of each Agent once it and every template are ready."""
    require_closed()
    if not _is_current(engine, organization_id, version):
        raise _Superseded
    _check_origins(kagent, settings.extensions, templates)
    deadline = now_fn() + timedelta(seconds=settings.ready_timeout)
    labels = selector(organization_id)
    for spec in templates:
        if spec.destinations:
            _write(kagent, render_policy(spec, settings.namespace))
    template_generations = {
        spec.name: _write(
            kagent, render_template(spec, settings.namespace, settings.worker_pool, settings.snapshot_location)
        )
        for spec in templates
    }
    agent_generations = {
        spec.name: _write(kagent, render(spec, settings.namespace, settings.harness, settings.mcp_server))
        for spec in agents
    }
    for state in kagent.listing(ObjectKind.AGENT, labels).states:
        if state.name not in agent_generations:
            kagent.delete(ObjectKind.AGENT, state.name)
    states = _wait_until_ready(
        engine, kagent, ObjectKind.AGENT, _AgentJudge(), organization_id, version, labels, agent_generations, deadline,
        now_fn, stopping,
    )
    judge = _TemplateJudge(settings.namespace, {spec.name: spec for spec in templates})
    _wait_until_ready(
        engine, kagent, ObjectKind.SANDBOX_TEMPLATE, judge, organization_id, version, labels, template_generations,
        deadline, now_fn, stopping,
    )
    return states


def _check_extensions(
    engine: Engine,
    sandboxes: Sandboxes,
    organization_id: UUID,
    version: int,
    templates: list[TemplateSpec],
    pinned: list[ExtensionVersion],
    stopping: Callable[[], bool],
) -> list[deployments.RecordedExtension]:
    """Check the extensions one after the other, in the order of their templates, and return what was checked."""
    versions = {found.extension: found for found in pinned}
    checked = []
    for template in templates:
        _require_wanted(engine, organization_id, version, stopping)
        found = versions[template.annotations[EXTENSION_ANNOTATION]]
        revision = check_extension(sandboxes, template, found)
        checked.append(deployments.RecordedExtension(found.extension, found.version, template.name, revision))
    return checked


def _check_origins(kagent: Kagent, settings: ExtensionSettings, templates: list[TemplateSpec]) -> None:
    """Refuse the version if any origin an extension asks for is one it may not reach.

    The installation may have changed since the manifest was registered, so each is judged again, and a service of the
    cluster is read: a name that is only an alias for another (an `ExternalName`) or has endpoints written by hand
    (no selector) could lead to kagent itself, which no list of origins can tell from the text of the name.
    """
    origins = sorted({destination.origin for spec in templates for destination in spec.destinations})
    for origin in origins:
        try:
            check_origin(origin, settings)
        except CatalogError as error:
            raise Rejection(error.code, str(error)) from None
    for origin in origins:
        service = internal_origin_service(origin)
        if service is not None:
            _require_plain_service(kagent, origin, service.namespace, service.name)


def _require_plain_service(kagent: Kagent, origin: str, namespace: str, name: str) -> None:
    found = kagent.service(namespace, name)
    if found is None:
        problem = "does not exist"
    elif found.type == EXTERNAL_NAME:
        problem = "is an ExternalName"
    elif not found.has_selector:
        problem = "has no selector"
    else:
        return
    raise Rejection(
        CatalogCode.ORIGIN_NOT_ALLOWED, f"the origin {origin!r} is the service {name} of the namespace {namespace}, which {problem}"
    )


def _write(kagent: Kagent, obj: dict) -> int:
    """Apply an object and return the generation kagent gave it, which is the one to wait for."""
    written = kagent.apply(obj)
    if written.generation is None:
        raise Rejection(KagentErrorCode.REFUSED, f"kagent answered an applied {obj['kind']} without its generation")
    return written.generation


class _Judge(Protocol):
    """What tells a kind of object that it is ready, will never be, or was not by the deadline."""

    def refuse(self, state: ObjectState) -> None:
        """Raise `Rejection` when a state that has observed the generation written says it can never work."""

    def ready(self, state: ObjectState, generation: int) -> bool: ...

    def expired(self, states: dict[str, ObjectState], generations: dict[str, int]) -> Rejection:
        """Why the version is rejected when the deadline came with some object not ready."""


def _wait_until_ready(
    engine: Engine,
    kagent: Kagent,
    kind: ObjectKind,
    judge: _Judge,
    organization_id: UUID,
    version: int,
    labels: dict[str, str],
    generations: dict[str, int],
    deadline: datetime,
    now_fn: Callable[[], datetime],
    stopping: Callable[[], bool],
) -> dict[str, ObjectState]:
    """List, then watch from the version of the list; list again when the watch ends or kagent forgot its version."""
    if not generations:
        return {}
    while True:
        listing = kagent.listing(kind, labels)
        states = {state.name: state for state in listing.states if state.name in generations}
        if _all_ready(judge, states, generations):
            return states
        _require_wanted(engine, organization_id, version, stopping)
        remaining = (deadline - now_fn()).total_seconds()
        if remaining <= 0:
            raise judge.expired(states, generations)
        seconds = min(MAX_WATCH_SECONDS, max(MIN_WATCH_SECONDS, math.ceil(remaining)))
        try:
            with closing(kagent.watch(kind, labels, listing.resource_version, seconds)) as events:
                for state in events:
                    if state.name in generations:
                        states[state.name] = state
                        if _all_ready(judge, states, generations):
                            return states
        except KagentError as error:
            if error.code != KagentErrorCode.EXPIRED:
                raise


def _all_ready(judge: _Judge, states: dict[str, ObjectState], generations: dict[str, int]) -> bool:
    """Whether every object is ready; raises `Rejection` as soon as one is seen to be refused.

    A state that has not observed the generation written says nothing yet: its conditions may belong to the spec
    before.
    """
    for name, generation in generations.items():
        state = states.get(name)
        if state is not None and _observed(state, generation):
            judge.refuse(state)
    return all(name in states and judge.ready(states[name], generations[name]) for name in generations)


class _AgentJudge:
    def refuse(self, state: ObjectState) -> None:
        for condition in state.conditions:
            if condition[0] in REFUSAL_CONDITIONS and condition[1] == "False":
                raise Rejection(KagentErrorCode.REFUSED, _describe(condition))
        if state.warnings:
            # A harness that cannot limit the tools exposes the whole server: such a version is never in force.
            raise Rejection(DeploymentCode.WARNING, "; ".join(state.warnings))

    def ready(self, state: ObjectState, generation: int) -> bool:
        return (
            _observed(state, generation)
            and state.latest_successful_revision is not None
            and state.latest_successful_revision == state.desired_revision
            and _is_true(state, READY_CONDITION)
            and not state.warnings
        )

    def expired(self, states: dict[str, ObjectState], generations: dict[str, int]) -> Rejection:
        return Rejection(DeploymentCode.NOT_READY, _not_ready(self, states, generations))


@dataclass(frozen=True)
class _TemplateJudge:
    """A template is ready when kagent has prepared it and applied the policies it refers to; `specs` are by name."""

    namespace: str
    specs: Mapping[str, TemplateSpec]

    def refuse(self, state: ObjectState) -> None:
        condition = _condition(state, EGRESS_CONDITION)
        if condition is not None and condition[1] == "False" and condition[2] in EGRESS_REFUSALS:
            raise self._egress_refused(state.name, condition)

    def ready(self, state: ObjectState, generation: int) -> bool:
        return _observed(state, generation) and _is_true(state, READY_CONDITION) and _is_true(state, EGRESS_CONDITION)

    def expired(self, states: dict[str, ObjectState], generations: dict[str, int]) -> Rejection:
        name = _first_not_ready(self, states, generations)
        state = states.get(name)
        condition = _condition(state, EGRESS_CONDITION) if state is not None and _observed(state, generations[name]) else None
        if condition is not None and condition[1] == "False":
            return self._egress_refused(name, condition)
        return Rejection(DeploymentCode.NOT_READY, _not_ready(self, states, generations))

    def _egress_refused(self, name: str, condition: tuple[str, str, str | None, str | None]) -> Rejection:
        spec = self.specs[name]
        message = f"{spec.annotations[EXTENSION_ANNOTATION]} {spec.annotations[VERSION_ANNOTATION]}: "
        keys = sorted({destination.credential.name for destination in spec.destinations if destination.credential})
        if keys:
            # Before what kagent says, which may be long: the stored message is cut at its end.
            message += (
                f"the credentials are read from the Secret {spec.secret_name} of the namespace {self.namespace},"
                f" which must hold the keys {', '.join(keys)}; "
            )
        message += _describe(condition)
        return Rejection(DeploymentCode.EGRESS, message)


def _observed(state: ObjectState, generation: int) -> bool:
    return state.observed_generation is not None and state.observed_generation >= generation


def _condition(state: ObjectState, kind: str) -> tuple[str, str, str | None, str | None] | None:
    return next((condition for condition in state.conditions if condition[0] == kind), None)


def _is_true(state: ObjectState, kind: str) -> bool:
    condition = _condition(state, kind)
    return condition is not None and condition[1] == "True"


def _first_not_ready(judge: _Judge, states: dict[str, ObjectState], generations: dict[str, int]) -> str:
    return next(name for name in generations if name not in states or not judge.ready(states[name], generations[name]))


def _not_ready(judge: _Judge, states: dict[str, ObjectState], generations: dict[str, int]) -> str:
    name = _first_not_ready(judge, states, generations)
    ready = _condition(states[name], READY_CONDITION) if name in states else None
    detail = _describe(ready) if ready else "kagent reports no Ready condition"
    return f"{name} was not ready in time: {detail}"


def _describe(condition: tuple[str, str, str | None, str | None]) -> str:
    kind, status, reason, message = condition
    head = f"{kind} is {status}" + (f" ({reason})" if reason else "")
    return f"{head}: {message}" if message else head


def _recorded(spec: AgentSpec, state: ObjectState) -> deployments.RecordedRevision:
    return deployments.RecordedRevision(
        agent_id=spec.annotations[AGENT_ANNOTATION],
        phase_id=spec.annotations[PHASE_ANNOTATION],
        kagent_name=spec.name,
        revision=state.latest_successful_revision,
        tools={"free": list(spec.free_tools), "approval": list(spec.approval_tools)},
    )


def _remove_unused(kagent: Kagent, organization_id: UUID, version: int, templates: list[TemplateSpec]) -> None:
    """Delete the templates and then the policies of the organization that the version in force does not use.

    Only now: the version before still needed them while it was in force. A failure leaves them for the next deployment
    and does not change what came of this one.
    """
    labels = selector(organization_id)
    wanted = {
        ObjectKind.SANDBOX_TEMPLATE: {spec.name for spec in templates},
        ObjectKind.EGRESS_POLICY: {spec.name for spec in templates if spec.destinations},
    }
    try:
        for kind, names in wanted.items():
            for state in kagent.listing(kind, labels).states:
                if state.name not in names:
                    kagent.delete(kind, state.name)
    except KagentError as error:
        logger.warning(
            "deployment organization=%s version=%s code=%s: unused sandbox objects are left for the next deployment",
            organization_id,
            version,
            error.code,
        )


def _is_current(engine: Engine, organization_id: UUID, version: int) -> bool:
    with engine.connect() as connection:
        return deployments.is_current(connection, organization_id, version)


def _require_wanted(engine: Engine, organization_id: UUID, version: int, stopping: Callable[[], bool]) -> None:
    """Go no further with a version that a newer one replaced, or when the process was asked to stop."""
    if not _is_current(engine, organization_id, version):
        raise _Superseded
    if stopping():
        raise _Interrupted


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
