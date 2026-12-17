from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from http.cookies import SimpleCookie
from threading import Barrier

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from kompany.access import issue_setup_code
from kompany.access.tokens import hash_secret

pytestmark = pytest.mark.db

EMAIL = "owner@example.test"
PASSWORD = "correct horse battery"
SETUP = "/api/v1/setup"
SESSIONS = "/api/v1/sessions"
ME = "/api/v1/me"


def _code(engine) -> str:
    with engine.begin() as connection:
        return issue_setup_code(connection)


def _create_owner(client, engine, **overrides):
    body = {"code": _code(engine), "name": "Ada", "email": EMAIL, "password": PASSWORD, **overrides}
    return client.post(SETUP, json=body)


def _log_in(client, transport="bearer", password=PASSWORD, email=EMAIL):
    return client.post(SESSIONS, json={"email": email, "password": password, "transport": transport})


def _error(response) -> str:
    return response.json()["error"]["code"]


def _rows(engine, query: str):
    with engine.connect() as connection:
        return connection.execute(text(query)).all()


@pytest.fixture
def owner(client, engine):
    assert _create_owner(client, engine).status_code == 201


def test_full_round_with_a_cookie(client, engine):
    assert client.get(SETUP).json() == {"owner_exists": False}

    created = _create_owner(client, engine)
    assert created.status_code == 201
    assert created.json()["email"] == EMAIL
    assert created.json()["role"] == "owner"
    assert client.get(SETUP).json() == {"owner_exists": True}

    assert _log_in(client, "cookie").status_code == 201
    assert client.get(ME).json()["email"] == EMAIL

    assert client.delete(f"{SESSIONS}/current").status_code == 204
    assert client.get(ME).status_code == 401
    assert _rows(engine, "SELECT 1 FROM kompany.api_session") == []


def test_get_setup_does_not_write(client, engine):
    client.get(SETUP)
    assert _rows(engine, "SELECT 1 FROM kompany.setup_code") == []


def test_bearer_login_and_me(client, owner):
    login = _log_in(client)
    assert "set-cookie" not in login.headers
    token = login.json()["token"]
    assert "expires_at" in login.json()
    assert client.get(ME, headers={"Authorization": f"Bearer {token}"}).json()["email"] == EMAIL
    assert client.get(ME, headers={"Authorization": f"Bearer {token}x"}).status_code == 401
    assert client.get(ME, headers={"Authorization": f"Basic {token}"}).status_code == 401
    assert client.get(ME).status_code == 401


def test_cookie_is_locked_down_and_the_body_has_no_token(client, owner):
    login = _log_in(client, "cookie")
    cookie = SimpleCookie(login.headers["set-cookie"])["kompany_session"]
    assert cookie["httponly"] and cookie["secure"]
    assert cookie["samesite"].lower() == "strict"
    assert cookie["path"] == "/api"
    assert cookie["max-age"] == str(30 * 24 * 3600)
    assert cookie.value not in login.text
    assert "token" not in login.json()


def test_cookie_and_bearer_must_agree(client, owner):
    cookie_token = _log_in(client, "cookie").cookies["kompany_session"]
    other = _log_in(TestClient(client.app, base_url="https://testserver")).json()["token"]
    assert client.get(ME, headers={"Authorization": f"Bearer {other}"}).status_code == 401
    assert client.get(ME, headers={"Authorization": f"Bearer {cookie_token}"}).status_code == 200


def test_wrong_setup_code_is_refused(client, engine):
    _code(engine)
    response = _create_owner(client, engine, code="not-the-code")
    assert (response.status_code, _error(response)) == (403, "invalid_setup_code")
    assert _rows(engine, "SELECT 1 FROM kompany.account") == []


def test_second_owner_is_refused_and_codes_are_gone(client, engine, owner):
    assert _rows(engine, "SELECT 1 FROM kompany.setup_code") == []
    response = _create_owner(client, engine, code="any-code", email="other@example.test")
    assert (response.status_code, _error(response)) == (409, "owner_exists")
    assert len(_rows(engine, "SELECT 1 FROM kompany.account")) == 1


@pytest.mark.parametrize(
    "overrides, status, code",
    [
        ({"password": "short"}, 422, "weak_password"),
        ({"password": "x" * 1025}, 422, "invalid_password"),
        ({"email": "no-at-sign"}, 422, "invalid_email"),
        ({"name": "  "}, 422, "invalid_name"),
    ],
)
def test_invalid_owner_data_is_refused_and_keeps_the_code(client, engine, overrides, status, code):
    response = _create_owner(client, engine, **overrides)
    assert (response.status_code, _error(response)) == (status, code)
    assert len(_rows(engine, "SELECT 1 FROM kompany.setup_code")) == 1


def test_concurrent_owner_creations_yield_exactly_one_owner(app, engine):
    threads = 4
    codes = [_code(engine) for _ in range(threads)]
    start = Barrier(threads)

    def create(index: int) -> int:
        client = TestClient(app, base_url="https://testserver")
        start.wait()
        body = {"code": codes[index], "name": f"Owner {index}", "email": f"o{index}@example.test", "password": PASSWORD}
        return client.post(SETUP, json=body).status_code

    with ThreadPoolExecutor(max_workers=threads) as pool:
        statuses = sorted(future.result() for future in [pool.submit(create, index) for index in range(threads)])

    assert statuses == [201, 409, 409, 409]
    assert len(_rows(engine, "SELECT 1 FROM kompany.account")) == 1
    assert _rows(engine, "SELECT 1 FROM kompany.setup_code") == []


def test_five_failures_lock_the_login_even_for_the_right_password(client, clock, engine, owner):
    for _ in range(5):
        assert _error(_log_in(client, password="wrong password!")) == "invalid_credentials"
    locked = _log_in(client)
    assert (locked.status_code, _error(locked)) == (429, "login_locked")
    assert locked.headers["Retry-After"] == str(15 * 60)
    assert len(_rows(engine, "SELECT 1 FROM kompany.login_failure")) == 5

    clock.advance(timedelta(minutes=14))
    assert _log_in(client).status_code == 429
    clock.advance(timedelta(minutes=1))
    assert _log_in(client).status_code == 201
    assert _rows(engine, "SELECT 1 FROM kompany.login_failure") == []


def test_a_success_clears_the_failures(client, engine, owner):
    for _ in range(4):
        _log_in(client, password="wrong password!")
    assert _log_in(client).status_code == 201
    assert _rows(engine, "SELECT 1 FROM kompany.login_failure") == []


def test_unknown_email_looks_like_a_wrong_password_and_is_counted(client, engine, owner):
    response = _log_in(client, email="nobody@example.test")
    assert (response.status_code, _error(response)) == (401, "invalid_credentials")
    assert _rows(engine, "SELECT email FROM kompany.login_failure") == [("nobody@example.test",)]


def test_any_login_purges_stale_failures_of_every_email(client, clock, engine, owner):
    """Failures on emails nobody retries must not pile up."""
    for n in range(3):
        _log_in(client, email=f"nobody{n}@example.test")
    clock.advance(timedelta(minutes=16))
    assert _log_in(client).status_code == 201
    assert _rows(engine, "SELECT email FROM kompany.login_failure") == []


def test_email_is_matched_after_normalization(client, owner):
    assert _log_in(client, email="  OWNER@Example.Test ").status_code == 201


def test_session_expires_after_30_days_without_use(client, clock, owner):
    token = _log_in(client).json()["token"]
    clock.advance(timedelta(days=31))
    assert client.get(ME, headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_session_renews_at_most_once_an_hour(client, clock, engine, owner):
    token = _log_in(client).json()["token"]
    headers = {"Authorization": f"Bearer {token}"}
    query = "SELECT last_used_at, expires_at FROM kompany.api_session"
    (started,) = _rows(engine, query)

    clock.advance(timedelta(minutes=10))
    assert client.get(ME, headers=headers).status_code == 200
    assert _rows(engine, query) == [started]

    clock.advance(timedelta(hours=2))
    assert client.get(ME, headers=headers).status_code == 200
    ((last_used_at, expires_at),) = _rows(engine, query)
    assert last_used_at == clock.now
    assert expires_at == clock.now + timedelta(days=30)


def test_logging_out_everywhere_closes_the_other_sessions(client, owner):
    first = _log_in(client).json()["token"]
    second = _log_in(client).json()["token"]
    assert client.delete(SESSIONS, headers={"Authorization": f"Bearer {first}"}).status_code == 204
    assert client.get(ME, headers={"Authorization": f"Bearer {second}"}).status_code == 401


def test_logging_out_one_session_keeps_the_others(client, owner):
    first = _log_in(client).json()["token"]
    second = _log_in(client).json()["token"]
    assert client.delete(f"{SESSIONS}/current", headers={"Authorization": f"Bearer {first}"}).status_code == 204
    assert client.get(ME, headers={"Authorization": f"Bearer {second}"}).status_code == 200


def test_unknown_host_is_refused(client):
    response = client.get(SETUP, headers={"Host": "evil.test"})
    assert (response.status_code, _error(response)) == (400, "host_not_allowed")


def test_errors_are_json_with_a_stable_shape(client, owner):
    missing = client.get("/api/v1/nothing")
    assert (missing.status_code, _error(missing)) == (404, "not_found")
    wrong_method = client.put(SETUP)
    assert (wrong_method.status_code, _error(wrong_method)) == (405, "method_not_allowed")
    unauthenticated = client.get(ME)
    assert unauthenticated.json()["error"].keys() == {"code", "message"}


def test_validation_errors_do_not_echo_the_input(client):
    response = client.post(SETUP, json={"code": "c", "name": "n", "email": "e@x", "password": "a-secret-pass", "extra": 1})
    assert (response.status_code, _error(response)) == (422, "invalid_request")
    assert "a-secret-pass" not in response.text


@pytest.mark.parametrize(
    "path, body",
    [
        (SETUP, {"code": "c", "name": "n", "email": "e@x", "password": 12345678901234}),
        (SETUP, {"code": 1, "name": "n", "email": "e@x", "password": "a-long-enough-pass"}),
        (SESSIONS, {"email": "e@x", "password": "p", "transport": True}),
        (SESSIONS, {"email": "e@x", "password": "p", "transport": 1}),
        (SESSIONS, {"email": 5, "password": "p", "transport": "cookie"}),
    ],
)
def test_a_value_of_the_wrong_type_is_refused_not_converted(client, path, body):
    response = client.post(path, json=body)
    assert (response.status_code, _error(response)) == (422, "invalid_request")


def test_the_ledger_never_holds_a_secret(client, engine):
    code = _code(engine)
    client.post(SETUP, json={"code": code, "name": "Ada Lovelace", "email": EMAIL, "password": PASSWORD})
    token = _log_in(client, "cookie").cookies["kompany_session"]
    bearer = _log_in(client).json()["token"]
    client.get(ME)
    client.delete(f"{SESSIONS}/current")
    for _ in range(5):
        _log_in(client, password="wrong password!")

    entries = _rows(engine, "SELECT kind, data FROM kompany.event ORDER BY seq")
    assert [kind for kind, _ in entries] == ["access.owner_created", "access.login_locked"]
    dump = " ".join(data for _, data in entries)
    for secret in (PASSWORD, "wrong password!", code, token, bearer, EMAIL, "Ada"):
        assert secret not in dump
    assert hash_secret(EMAIL) in dump


def test_stored_values_are_hashes_only(client, engine, owner):
    token = _log_in(client).json()["token"]
    assert _rows(engine, "SELECT token_hash FROM kompany.api_session") == [(hash_secret(token),)]
    ((password_hash,),) = _rows(engine, "SELECT password_hash FROM kompany.account")
    assert password_hash.startswith("$argon2id$") and PASSWORD not in password_hash
