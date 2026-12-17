import logging
from http import HTTPStatus

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from kompany.access import AccessError, ErrorCode, LoginLocked

logger = logging.getLogger(__name__)

INVALID_REQUEST = "invalid_request"
NOT_FOUND = "not_found"
HOST_NOT_ALLOWED = "host_not_allowed"
INTERNAL_ERROR = "internal_error"

STATUS = {
    ErrorCode.INVALID_SETUP_CODE: 403,
    ErrorCode.OWNER_EXISTS: 409,
    ErrorCode.WEAK_PASSWORD: 422,
    ErrorCode.INVALID_PASSWORD: 422,
    ErrorCode.INVALID_EMAIL: 422,
    ErrorCode.INVALID_NAME: 422,
    ErrorCode.INVALID_CREDENTIALS: 401,
    ErrorCode.NOT_AUTHENTICATED: 401,
    ErrorCode.LOGIN_LOCKED: 429,
}


def error_response(status: int, code: str, message: str, headers: dict[str, str] | None = None) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status, headers=headers)


def _access_error(_: Request, error: AccessError) -> JSONResponse:
    headers = {"Retry-After": str(error.retry_after)} if isinstance(error, LoginLocked) else None
    return error_response(STATUS[error.code], error.code, str(error), headers)


def _validation_error(_: Request, error: RequestValidationError) -> JSONResponse:
    # Only where and why: the default body echoes the input, which may be a password.
    problems = "; ".join(f"{'.'.join(str(part) for part in item['loc'])}: {item['msg']}" for item in error.errors())
    return error_response(422, INVALID_REQUEST, problems)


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
    app.add_exception_handler(RequestValidationError, _validation_error)
    app.add_exception_handler(StarletteHTTPException, _http_error)
    app.add_exception_handler(Exception, _unexpected_error)
