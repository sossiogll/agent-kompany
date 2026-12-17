from dataclasses import dataclass, field
from datetime import datetime, timedelta
from math import ceil
from uuid import UUID

from sqlalchemy import Connection, and_, delete, func, insert, select, text, update

from kompany import ledger
from kompany.access.account import Account
from kompany.access.errors import AccessError, ErrorCode, LoginLocked
from kompany.access.passwords import hash_password, needs_rehash, spend_verification_time, verify_password
from kompany.access.tokens import hash_secret, new_secret
from kompany.access.validation import normalize_email
from kompany.storage.tables import account, api_session, login_failure

SESSION_LIFETIME = timedelta(days=30)
# A session is renewed at most this often, so reading does not write on every request.
RENEWAL_INTERVAL = timedelta(hours=1)
MAX_FAILURES = 5
LOCK_WINDOW = timedelta(minutes=15)

# Serializes the attempts on one email: counting failures and then recording one must not interleave.
LOGIN_LOCK_NAMESPACE = 0x4B4C4F47


@dataclass(frozen=True)
class Login:
    account: Account
    token: str = field(repr=False)
    expires_at: datetime


def _to_account(row) -> Account:
    return Account(row.id, row.name, row.email, row.role)


@dataclass(frozen=True)
class Refused:
    """A refused login: its transaction must still be committed, to keep the failure it recorded."""

    error: AccessError


def delete_expired(connection: Connection, now: datetime) -> None:
    """Drop expired sessions and stale failures of everybody, so failures on unknown emails do not pile up."""
    connection.execute(delete(api_session).where(api_session.c.expires_at <= now))
    connection.execute(delete(login_failure).where(login_failure.c.at <= now - LOCK_WINDOW))


def _recent_failures(connection: Connection, email: str, now: datetime) -> tuple[int, datetime | None]:
    count, last = connection.execute(
        select(func.count(), func.max(login_failure.c.at)).where(
            and_(login_failure.c.email == email, login_failure.c.at > now - LOCK_WINDOW)
        )
    ).one()
    return count, last


def log_in(connection: Connection, email: str, password: str, now: datetime) -> Login | Refused:
    email = normalize_email(email)
    connection.execute(
        text("SELECT pg_advisory_xact_lock(:namespace, hashtext(:email))"),
        {"namespace": LOGIN_LOCK_NAMESPACE, "email": email},
    )
    delete_expired(connection, now)

    count, last = _recent_failures(connection, email, now)
    if count >= MAX_FAILURES:
        return Refused(LoginLocked(ceil((last + LOCK_WINDOW - now).total_seconds())))

    row = connection.execute(select(account).where(account.c.email == email)).first()
    if row is None:
        spend_verification_time(password)
    if row is None or not verify_password(row.password_hash, password):
        connection.execute(insert(login_failure).values(email=email, at=now))
        if count + 1 == MAX_FAILURES:
            # The email is not written to the ledger, only its digest.
            ledger.append(connection, "access.login_locked", {"email_hash": hash_secret(email)})
        return Refused(AccessError(ErrorCode.INVALID_CREDENTIALS, "the email or the password is wrong"))

    connection.execute(delete(login_failure).where(login_failure.c.email == email))
    if needs_rehash(row.password_hash):
        connection.execute(
            update(account).where(account.c.id == row.id).values(password_hash=hash_password(password))
        )
    token = new_secret()
    expires_at = now + SESSION_LIFETIME
    connection.execute(
        insert(api_session).values(
            token_hash=hash_secret(token),
            account_id=row.id,
            created_at=now,
            last_used_at=now,
            expires_at=expires_at,
        )
    )
    return Login(_to_account(row), token, expires_at)


def authenticate(connection: Connection, token: str, now: datetime) -> Account:
    token_hash = hash_secret(token)
    row = connection.execute(
        select(account, api_session.c.expires_at)
        .join(api_session, api_session.c.account_id == account.c.id)
        .where(api_session.c.token_hash == token_hash)
    ).first()
    if row is None or row.expires_at <= now:
        raise AccessError(ErrorCode.NOT_AUTHENTICATED, "not authenticated")
    # Conditional, so concurrent requests renew once and a busy session writes at most hourly.
    connection.execute(
        update(api_session)
        .where(api_session.c.token_hash == token_hash, api_session.c.last_used_at < now - RENEWAL_INTERVAL)
        .values(last_used_at=now, expires_at=now + SESSION_LIFETIME)
    )
    return _to_account(row)


def log_out(connection: Connection, token: str) -> None:
    connection.execute(delete(api_session).where(api_session.c.token_hash == hash_secret(token)))


def log_out_everywhere(connection: Connection, account_id: UUID) -> None:
    connection.execute(delete(api_session).where(api_session.c.account_id == account_id))
