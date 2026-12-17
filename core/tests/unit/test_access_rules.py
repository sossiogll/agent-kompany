from uuid import uuid4

import pytest

from kompany.access import AccessError, Account, ErrorCode, require_owner
from kompany.access.passwords import hash_password, needs_rehash, verify_password
from kompany.access.tokens import hash_secret, new_secret
from kompany.access.validation import validate_email, validate_name, validate_password
from kompany.api.errors import STATUS


@pytest.mark.parametrize("email", ["owner@example.test", "  Owner@Example.TEST \n"])
def test_email_is_stored_trimmed_and_lowercase(email):
    assert validate_email(email) == "owner@example.test"


@pytest.mark.parametrize("email", ["", "owner", "@example.test", "owner@", "a@b@c", "a b@example.test", "a@exa mple.test"])
def test_invalid_emails_are_refused(email):
    with pytest.raises(AccessError) as error:
        validate_email(email)
    assert error.value.code == ErrorCode.INVALID_EMAIL


def test_password_length_bounds():
    validate_password("a" * 12)
    validate_password("a" * 1024)
    with pytest.raises(AccessError) as short:
        validate_password("a" * 11)
    with pytest.raises(AccessError) as long:
        validate_password("a" * 1025)
    assert short.value.code == ErrorCode.WEAK_PASSWORD
    assert long.value.code == ErrorCode.INVALID_PASSWORD


def test_name_must_not_be_blank():
    assert validate_name("  Ada ") == "Ada"
    with pytest.raises(AccessError) as error:
        validate_name("   ")
    assert error.value.code == ErrorCode.INVALID_NAME


def test_secret_hash_is_a_stable_sha256_digest_that_hides_the_secret():
    digest = hash_secret("a-token")
    assert digest == hash_secret("a-token") != hash_secret("another")
    assert len(digest) == 64 and "a-token" not in digest


def test_new_secrets_are_distinct_and_long():
    assert new_secret() != new_secret()
    assert len(new_secret()) >= 43


def test_password_hash_is_argon2id_and_verifies():
    hashed = hash_password("correct horse battery")
    assert hashed.startswith("$argon2id$")
    assert verify_password(hashed, "correct horse battery")
    assert not verify_password(hashed, "wrong horse battery")
    assert not needs_rehash(hashed)


def test_a_corrupt_stored_hash_counts_as_a_mismatch():
    assert not verify_password("not-a-hash", "whatever password")


def test_every_error_code_has_an_http_status():
    assert set(STATUS) == set(ErrorCode)


def test_the_owner_is_allowed():
    require_owner(Account(uuid4(), "Ada", "ada@example.test", "owner"))


@pytest.mark.parametrize("role", ["admin", "member", "", "Owner"])
def test_any_other_role_is_not_allowed(role):
    """The database holds only the owner today, so another role is forged here."""
    with pytest.raises(AccessError) as error:
        require_owner(Account(uuid4(), "Bob", "bob@example.test", role))
    assert error.value.code == ErrorCode.NOT_ALLOWED
