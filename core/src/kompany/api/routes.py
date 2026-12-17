from datetime import datetime

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import Connection

from kompany import access
from kompany.access import SESSION_LIFETIME
from kompany.api.deps import COOKIE_PATH, SESSION_COOKIE, Authenticated, authenticated, current_time, transaction
from kompany.api.models import AccountOut, ErrorResponse, LoginRequest, SessionOut, SetupRequest, SetupState

router = APIRouter(prefix="/api/v1")

ERRORS = {"model": ErrorResponse}


def _account_out(account: access.Account) -> AccountOut:
    return AccountOut(id=account.id, name=account.name, email=account.email, role=account.role)


@router.get("/setup", response_model=SetupState)
def get_setup(connection: Connection = Depends(transaction)) -> SetupState:
    return SetupState(owner_exists=access.owner_exists(connection))


@router.post(
    "/setup",
    status_code=201,
    response_model=AccountOut,
    responses={403: ERRORS, 409: ERRORS, 422: ERRORS},
)
def create_owner(body: SetupRequest, connection: Connection = Depends(transaction)) -> AccountOut:
    return _account_out(access.create_owner(connection, body.code, body.name, body.email, body.password))


@router.post(
    "/sessions",
    status_code=201,
    response_model=SessionOut,
    response_model_exclude_none=True,
    responses={401: ERRORS, 422: ERRORS, 429: ERRORS},
)
def log_in(
    body: LoginRequest,
    request: Request,
    response: Response,
    now: datetime = Depends(current_time),
) -> SessionOut:
    # Its own transaction, committed even when the login is refused: the failure it records must stay.
    with request.app.state.engine.begin() as connection:
        login = access.log_in(connection, body.email, body.password, now)
    if isinstance(login, access.Refused):
        raise login.error
    if body.transport == "cookie":
        response.set_cookie(
            SESSION_COOKIE,
            login.token,
            max_age=int(SESSION_LIFETIME.total_seconds()),
            path=COOKIE_PATH,
            secure=True,
            httponly=True,
            samesite="strict",
        )
        return SessionOut(account=_account_out(login.account), expires_at=login.expires_at)
    return SessionOut(account=_account_out(login.account), expires_at=login.expires_at, token=login.token)


@router.get("/me", response_model=AccountOut, responses={401: ERRORS})
def get_me(caller: Authenticated = Depends(authenticated)) -> AccountOut:
    return _account_out(caller.account)


@router.delete("/sessions/current", status_code=204, responses={401: ERRORS})
def log_out(
    response: Response,
    caller: Authenticated = Depends(authenticated),
    connection: Connection = Depends(transaction),
) -> None:
    access.log_out(connection, caller.token)
    if caller.via_cookie:
        response.delete_cookie(SESSION_COOKIE, path=COOKIE_PATH, secure=True, httponly=True, samesite="strict")


@router.delete("/sessions", status_code=204, responses={401: ERRORS})
def log_out_everywhere(
    caller: Authenticated = Depends(authenticated), connection: Connection = Depends(transaction)
) -> None:
    access.log_out_everywhere(connection, caller.account.id)
