from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime

from fastapi import Depends, Request
from sqlalchemy import Connection

from kompany import access
from kompany.access import AccessError, Account, ErrorCode

SESSION_COOKIE = "kompany_session"
COOKIE_PATH = "/api"
BEARER_PREFIX = "bearer "


def current_time() -> datetime:
    """A dependency so tests can move the clock."""
    return datetime.now(UTC)


def transaction(request: Request) -> Iterator[Connection]:
    """One transaction per request: committed when the route succeeds, rolled back on any error."""
    with request.app.state.engine.begin() as connection:
        yield connection


@dataclass(frozen=True)
class Authenticated:
    account: Account
    token: str
    via_cookie: bool


def _not_authenticated() -> AccessError:
    return AccessError(ErrorCode.NOT_AUTHENTICATED, "not authenticated")


def authenticated(
    request: Request,
    connection: Connection = Depends(transaction),
    now: datetime = Depends(current_time),
) -> Authenticated:
    """The only way a route learns who is calling: a bearer token or the session cookie, never two different ones."""
    header = request.headers.get("authorization")
    cookie = request.cookies.get(SESSION_COOKIE)
    bearer = None
    if header is not None:
        if not header.lower().startswith(BEARER_PREFIX) or not header[len(BEARER_PREFIX):].strip():
            raise _not_authenticated()
        bearer = header[len(BEARER_PREFIX):].strip()
    if bearer is not None and cookie is not None and bearer != cookie:
        raise _not_authenticated()
    token = bearer if bearer is not None else cookie
    if token is None:
        raise _not_authenticated()
    return Authenticated(access.authenticate(connection, token, now), token, cookie is not None)


def owner(caller: Authenticated = Depends(authenticated)) -> Account:
    """The authenticated owner: every route that changes or reads an organization's statute takes it."""
    access.require_owner(caller.account)
    return caller.account
