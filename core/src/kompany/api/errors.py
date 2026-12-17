import logging
from http import HTTPStatus

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from kompany.access import AccessError, ErrorCode, LoginLocked
from kompany.org import ErrorCode as StatuteCode
from kompany.org import StatuteError, statute_error

logger = logging.getLogger(__name__)

INVALID_REQUEST = "invalid_request"
NOT_FOUND = "not_found"
HOST_NOT_ALLOWED = "host_not_allowed"
INTERNAL_ERROR = "internal_error"
REQUEST_TOO_LARGE = "request_too_large"

# A document in the body is told apart by this location: its errors are the statute's, not the request's.
DOCUMENT_LOCATION = ("body", "document")

STATUS = {
    ErrorCode.INVALID_SETUP_CODE: 403,
    ErrorCode.OWNER_EXISTS: 409,
    ErrorCode.WEAK_PASSWORD: 422,
    ErrorCode.INVALID_PASSWORD: 422,
    ErrorCode.INVALID_EMAIL: 422,
    ErrorCode.INVALID_NAME: 422,
    ErrorCode.INVALID_CREDENTIALS: 401,
    ErrorCode.NOT_AUTHENTICATED: 401,
    ErrorCode.NOT_ALLOWED: 403,
    ErrorCode.LOGIN_LOCKED: 429,
}

STATUTE_STATUS = {
    StatuteCode.INVALID_DOCUMENT: 422,
    StatuteCode.UNSUPPORTED_SCHEMA: 422,
    StatuteCode.DOCUMENT_TOO_LARGE: 422,
    StatuteCode.ORG_CHART_CYCLE: 422,
    StatuteCode.INVALID_VALUE: 422,
    StatuteCode.MISSING_REFERENCE: 422,
    StatuteCode.DUPLICATE: 422,
    StatuteCode.UNKNOWN_ORGANIZATION: 404,
    StatuteCode.NO_STATUTE: 404,
    StatuteCode.UNKNOWN_VERSION: 404,
    StatuteCode.UNKNOWN_PROPOSAL: 404,
    StatuteCode.STALE_PROPOSAL: 409,
    StatuteCode.ALREADY_APPROVED: 409,
    StatuteCode.NOT_REJECTED: 409,
    StatuteCode.SNAPSHOT_MISMATCH: 500,
}


def error_response(
    status: int,
    code: str,
    message: str,
    headers: dict[str, str] | None = None,
    path: str | None = None,
    constraint: str | None = None,
) -> JSONResponse:
    body = {"code": code, "message": message}
    # The contract only grows: these two are there when they say something, and absent otherwise.
    if path is not None:
        body["path"] = path
    if constraint is not None:
        body["constraint"] = constraint
    return JSONResponse({"error": body}, status_code=status, headers=headers)


def _access_error(_: Request, error: AccessError) -> JSONResponse:
    headers = {"Retry-After": str(error.retry_after)} if isinstance(error, LoginLocked) else None
    return error_response(STATUS[error.code], error.code, str(error), headers)


def _statute_error(_: Request, error: StatuteError) -> JSONResponse:
    status = STATUTE_STATUS[error.code]
    if status == 500:
        # The code only: the failure is the core's, and what it compared is a document.
        logger.error("statute failure %s", error.code)
    return error_response(status, error.code, str(error), path=error.path, constraint=error.constraint)


def _validation_error(request: Request, error: RequestValidationError) -> JSONResponse:
    problems = error.errors()
    if tuple(problems[0]["loc"][:2]) == DOCUMENT_LOCATION and isinstance(error.body, dict) and "document" in error.body:
        relative = [{**problem, "loc": problem["loc"][2:]} for problem in problems]
        return _statute_error(request, statute_error(relative, error.body["document"]))
    # Only where and why: the default body echoes the input, which may be a password.
    described = "; ".join(f"{'.'.join(str(part) for part in item['loc'])}: {item['msg']}" for item in problems)
    return error_response(422, INVALID_REQUEST, described)


def _http_error(_: Request, error: StarletteHTTPException) -> JSONResponse:
    if error.status_code == 404:
        return error_response(404, NOT_FOUND, "not found")
    code = HTTPStatus(error.status_code).phrase.lower().replace(" ", "_")
    return error_response(error.status_code, code, HTTPStatus(error.status_code).phrase)


def _unexpected_error(_: Request, error: Exception) -> JSONResponse:
    # The type only: the message of a driver error may quote what was being written.
    logger.error("unhandled %s", type(error).__name__)
    return error_response(500, INTERNAL_ERROR, "internal error")


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(AccessError, _access_error)
    app.add_exception_handler(StatuteError, _statute_error)
    app.add_exception_handler(RequestValidationError, _validation_error)
    app.add_exception_handler(StarletteHTTPException, _http_error)
    app.add_exception_handler(Exception, _unexpected_error)
