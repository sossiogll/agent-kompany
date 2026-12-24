"""The `runs` process: applies every approved version to kagent, one organization at a time.

It is woken by the notification an approval sends and, in case it missed one or a crash left work half done, by a
sweep at a fixed interval. An organization is worked on by one process at a time: the lock that says so lives as long
as the connection that holds it, so a process that dies releases it by dying.
"""
import logging
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from uuid import UUID

from psycopg import Connection as DriverConnection
from sqlalchemy import Connection, Engine, text

from kompany.config import KagentSettings
from kompany.kagent import Kagent, Sandboxes
from kompany.org import deployments
from kompany.runs.apply import apply_version

logger = logging.getLogger(__name__)

# The sweep only recovers what the notification did not deliver (a crash, a postponed attempt that has come due), so
# a minute is enough, and cheap: one indexed read of a table that holds a few rows per organization.
SWEEP_INTERVAL = 60
# Between two looks at the stop request while waiting; the wait itself is local, nothing is asked of the database.
STOP_CHECK_INTERVAL = 1.0
# How many deployments one read of the claimable ones returns: enough that a round rarely needs a second read.
CLAIM_BATCH = 50
# The first part of the lock key, so the organizations' locks do not meet any other advisory lock of the database.
LOCK_CLASS = 0x4B4F4D50


def _now() -> datetime:
    return datetime.now(UTC)


def claim_organization(connection: Connection, organization_id: UUID) -> bool:
    """Take the organization for this connection, if nobody else holds it; it stays taken until released or closed."""
    return connection.execute(
        text("SELECT pg_try_advisory_lock(CAST(:class AS integer), hashtext(CAST(:organization AS text)))"),
        {"class": LOCK_CLASS, "organization": str(organization_id)},
    ).scalar_one()


def release_organization(connection: Connection, organization_id: UUID) -> None:
    connection.execute(
        text("SELECT pg_advisory_unlock(CAST(:class AS integer), hashtext(CAST(:organization AS text)))"),
        {"class": LOCK_CLASS, "organization": str(organization_id)},
    )


def run(
    engine: Engine,
    kagent: Kagent,
    sandboxes: Sandboxes,
    settings: KagentSettings,
    require_closed: Callable[[], None],
    stop: threading.Event,
    now_fn: Callable[[], datetime] = _now,
    sweep_interval: float = SWEEP_INTERVAL,
    stop_check_interval: float = STOP_CHECK_INTERVAL,
) -> None:
    """Work until `stop` is set; a deployment being waited for is left `applying`, for the next worker."""
    with _dedicated(engine) as locks, _dedicated(engine) as listener:
        # Before the first look: an approval made from now on is heard, one made before is found by the look.
        listener.execute(text(f"LISTEN {deployments.NOTIFY_CHANNEL}"))
        notifications = listener.connection.driver_connection
        while not stop.is_set():
            _drain(engine, kagent, sandboxes, settings, require_closed, locks, stop, now_fn)
            _wait(notifications, stop, sweep_interval, stop_check_interval)


@contextmanager
def _dedicated(engine: Engine) -> Iterator[Connection]:
    """A connection kept for the whole run and closed for good at the end, so the session state it holds (a lock, a
    subscription) never goes back to the pool."""
    connection = engine.connect().execution_options(isolation_level="AUTOCOMMIT")
    try:
        yield connection
    finally:
        connection.invalidate()
        connection.close()


def _drain(
    engine: Engine,
    kagent: Kagent,
    sandboxes: Sandboxes,
    settings: KagentSettings,
    require_closed: Callable[[], None],
    locks: Connection,
    stop: threading.Event,
    now_fn: Callable[[], datetime],
) -> None:
    """Work through the claimable deployments until none is left, each at most once: a postponed one waits its turn."""
    tried: set[tuple[UUID, int]] = set()
    while not stop.is_set():
        with engine.connect() as connection:
            claimable = [key for key in deployments.claimable(connection, now_fn(), CLAIM_BATCH) if key not in tried]
        if not claimable:
            return
        for organization_id, version in claimable:
            if stop.is_set():
                return
            tried.add((organization_id, version))
            _work(engine, kagent, sandboxes, settings, require_closed, locks, organization_id, version, now_fn, stop)


def _work(
    engine: Engine,
    kagent: Kagent,
    sandboxes: Sandboxes,
    settings: KagentSettings,
    require_closed: Callable[[], None],
    locks: Connection,
    organization_id: UUID,
    version: int,
    now_fn: Callable[[], datetime],
    stop: threading.Event,
) -> None:
    if not claim_organization(locks, organization_id):
        return
    try:
        with engine.begin() as connection:
            if not deployments.start(connection, organization_id, version, now_fn()):
                return
        outcome = apply_version(
            engine, kagent, sandboxes, settings, require_closed, organization_id, version, now_fn, stopping=stop.is_set
        )
        logger.info(
            "deployment organization=%s version=%s outcome=%s code=%s",
            organization_id,
            version,
            outcome.result,
            outcome.code,
        )
    finally:
        release_organization(locks, organization_id)


def _wait(notifications: DriverConnection, stop: threading.Event, sweep_interval: float, stop_check_interval: float) -> None:
    """Return at the first notification, at the end of the sweep interval, or when `stop` is set."""
    deadline = time.monotonic() + sweep_interval
    while not stop.is_set():
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return
        for _ in notifications.notifies(timeout=min(remaining, stop_check_interval), stop_after=1):
            return
