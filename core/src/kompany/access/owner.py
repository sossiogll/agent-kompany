from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import Connection, delete, exists, insert, select
from sqlalchemy.exc import IntegrityError

from kompany import ledger
from kompany.access.account import Account
from kompany.access.errors import AccessError, ErrorCode
from kompany.access.passwords import hash_password
from kompany.access.tokens import hash_secret, new_secret
from kompany.access.validation import validate_email, validate_name, validate_password
from kompany.storage.tables import account, setup_code

OWNER_ROLE = "owner"


def owner_exists(connection: Connection) -> bool:
    return connection.execute(select(exists().where(account.c.role == OWNER_ROLE))).scalar_one()


def issue_setup_code(connection: Connection) -> str | None:
    """A new code while there is no owner, `None` once there is one; every code stays valid until the owner exists."""
    if owner_exists(connection):
        return None
    code = new_secret()
    connection.execute(insert(setup_code).values(code_hash=hash_secret(code), created_at=datetime.now(UTC)))
    return code


def create_owner(connection: Connection, code: str, name: str, email: str, password: str) -> Account:
    if owner_exists(connection):
        raise AccessError(ErrorCode.OWNER_EXISTS, "the owner already exists")
    known = connection.execute(select(exists().where(setup_code.c.code_hash == hash_secret(code)))).scalar_one()
    if not known:
        raise AccessError(ErrorCode.INVALID_SETUP_CODE, "the setup code is not valid")
    name = validate_name(name)
    email = validate_email(email)
    validate_password(password)

    created = Account(uuid4(), name, email, OWNER_ROLE)
    try:
        # A savepoint, so losing the race leaves the caller's transaction usable.
        with connection.begin_nested():
            connection.execute(
                insert(account).values(
                    id=created.id,
                    name=created.name,
                    email=created.email,
                    password_hash=hash_password(password),
                    role=created.role,
                    created_at=datetime.now(UTC),
                )
            )
    except IntegrityError:
        # The partial unique index lets one concurrent creation win; the others land here.
        raise AccessError(ErrorCode.OWNER_EXISTS, "the owner already exists") from None
    connection.execute(delete(setup_code))
    ledger.append(connection, "access.owner_created", {"account_id": str(created.id)})
    return created
