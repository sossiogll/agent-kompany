from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

# Bounds that protect the hashing and the storage from oversized input; the access layer owns the real rules.
MAX_EMAIL_LENGTH = 320
MAX_LOGIN_PASSWORD_LENGTH = 1024


class Request(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class ErrorBody(BaseModel):
    code: str
    message: str


class ErrorResponse(BaseModel):
    error: ErrorBody


class SetupState(BaseModel):
    owner_exists: bool


class SetupRequest(Request):
    code: str = Field(repr=False)
    name: str
    email: str
    password: str = Field(repr=False)


class AccountOut(BaseModel):
    id: UUID
    name: str
    email: str
    role: str


class LoginRequest(Request):
    email: str = Field(max_length=MAX_EMAIL_LENGTH)
    password: str = Field(max_length=MAX_LOGIN_PASSWORD_LENGTH, repr=False)
    transport: Literal["cookie", "bearer"]


class SessionOut(BaseModel):
    account: AccountOut
    expires_at: datetime
    # Present only for the bearer transport: a cookie session never shows its token to the page.
    token: str | None = Field(default=None, repr=False)
