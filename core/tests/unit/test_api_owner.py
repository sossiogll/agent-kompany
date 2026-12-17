from uuid import uuid4

import pytest

from kompany.access import AccessError, Account, ErrorCode
from kompany.api.deps import Authenticated, owner
from kompany.api.errors import STATUS


def caller(role: str) -> Authenticated:
    return Authenticated(Account(uuid4(), "Ada", "ada@example.test", role), "token", False)


def test_the_owner_dependency_gives_the_owner():
    owned = caller("owner")
    assert owner(owned) == owned.account


def test_the_owner_dependency_refuses_anyone_else_with_a_403():
    """The database holds only the owner today, so another role is forged here."""
    with pytest.raises(AccessError) as error:
        owner(caller("admin"))
    assert error.value.code == ErrorCode.NOT_ALLOWED
    assert STATUS[error.value.code] == 403
