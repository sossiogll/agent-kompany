import base64
import json
import time

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from support_identity import AUDIENCE, ISSUER, Issuer, JwksServer

from kompany.mcp import KeysUnavailable, TokenError, TokenVerifier
from kompany.mcp.tokens import KEYS_COOLDOWN_SECONDS, LEEWAY_SECONDS, MAX_TOKEN_LENGTH


@pytest.fixture
def issuer():
    return Issuer()


@pytest.fixture
def jwks(tmp_path, issuer):
    server = JwksServer(tmp_path, issuer.jwks)
    yield server
    server.stop()


def verifier_of(jwks, audience=AUDIENCE):
    return TokenVerifier(ISSUER, audience, jwks.url, str(jwks.ca_file))


@pytest.fixture
def verifier(jwks):
    return verifier_of(jwks)


def refused(verifier, token, error=TokenError):
    with pytest.raises(error) as raised:
        verifier.verify(token)
    assert not token or (token not in str(raised.value) and token not in repr(raised.value))
    return raised.value


# A token that is valid


def test_a_valid_token_passes(verifier, issuer):
    verifier.verify(issuer.token())


def test_a_token_signed_with_es384_passes(tmp_path):
    issuer = Issuer(algorithm="ES384")
    server = JwksServer(tmp_path, issuer.jwks)
    try:
        verifier_of(server).verify(issuer.token())
        refused(verifier_of(server), Issuer(algorithm="ES384").token())
    finally:
        server.stop()


def test_both_algorithms_pass_while_an_issuer_moves_from_one_to_the_other(tmp_path, issuer):
    newer = Issuer("key-2", algorithm="ES384")
    server = JwksServer(tmp_path, {"keys": issuer.jwks["keys"] + newer.jwks["keys"]})
    try:
        verifier = verifier_of(server)
        verifier.verify(issuer.token())
        verifier.verify(newer.token())
    finally:
        server.stop()


def test_an_audience_list_that_holds_ours_passes(verifier, issuer):
    verifier.verify(issuer.token(aud=["other", AUDIENCE]))
    verifier.verify(issuer.token(aud=AUDIENCE))


def test_a_token_expired_within_the_leeway_passes_and_beyond_it_does_not(verifier, issuer):
    now = int(time.time())
    verifier.verify(issuer.token(exp=now - LEEWAY_SECONDS // 2))
    refused(verifier, issuer.token(exp=now - 2 * LEEWAY_SECONDS))


def test_a_token_that_starts_later_is_refused(verifier, issuer):
    now = int(time.time())
    refused(verifier, issuer.token(nbf=now + 2 * LEEWAY_SECONDS))
    verifier.verify(issuer.token(nbf=now + LEEWAY_SECONDS // 2))


# A token that is not


def test_a_token_signed_by_another_key_is_refused(verifier):
    refused(verifier, Issuer().token())


def test_a_token_that_names_no_algorithm_is_refused(verifier, issuer):
    unsigned = jwt.encode({"iss": ISSUER, "aud": AUDIENCE, "sub": "s"}, key=None, algorithm="none", headers={"kid": issuer.key_id})
    refused(verifier, unsigned)


def test_a_token_signed_with_a_shared_secret_is_refused(verifier, issuer):
    refused(verifier, issuer.token(key="x" * 32, algorithm="HS256"))


@pytest.mark.parametrize(
    "algorithm, make_key",
    [
        ("RS256", lambda: rsa.generate_private_key(65537, 2048)),
        ("ES512", lambda: ec.generate_private_key(ec.SECP521R1())),
    ],
)
def test_a_token_of_another_algorithm_is_refused_before_any_key_is_fetched(verifier, issuer, jwks, algorithm, make_key):
    refused(verifier, issuer.token(key=make_key(), algorithm=algorithm))
    assert jwks.requests == 0


@pytest.mark.parametrize("headers", [{"kid": None}, {"kid": ""}])
def test_a_token_without_a_key_id_is_refused_before_any_key_is_fetched(verifier, issuer, jwks, headers):
    refused(verifier, issuer.token(headers=headers))
    assert jwks.requests == 0


def test_a_key_id_that_is_not_text_is_refused(verifier, jwks):
    def segment(value: dict) -> str:
        return base64.urlsafe_b64encode(json.dumps(value).encode()).rstrip(b"=").decode()

    refused(verifier, f"{segment({'alg': 'ES256', 'kid': 7})}.{segment({})}.c2ln")
    assert jwks.requests == 0


def test_a_token_with_another_issuer_or_audience_is_refused(verifier, issuer):
    refused(verifier, issuer.token(iss="https://other.test"))
    refused(verifier, issuer.token(aud="someone-else"))
    refused(verifier, issuer.token(aud=["a", "b"]))


@pytest.mark.parametrize("claim", ["exp", "iat", "nbf", "iss", "aud", "sub"])
def test_a_token_without_a_required_claim_is_refused(verifier, issuer, claim):
    refused(verifier, issuer.token(**{claim: None}))


def test_a_token_longer_than_kagents_limit_is_refused_before_it_is_parsed(verifier, jwks):
    refused(verifier, "a" * (MAX_TOKEN_LENGTH + 1))
    assert jwks.requests == 0


@pytest.mark.parametrize("token", ["", "garbage", "a.b.c", "....", "eyJhbGciOiJFUzI1NiJ9.e30.x"])
def test_garbage_is_refused(verifier, token):
    refused(verifier, token)


@pytest.mark.parametrize("signed, published", [("ES256", "ES384"), ("ES384", "ES256")])
def test_a_token_whose_key_is_of_the_other_algorithm_is_refused(tmp_path, signed, published):
    server = JwksServer(tmp_path, Issuer(algorithm=published).jwks)
    try:
        error = refused(verifier_of(server), Issuer(algorithm=signed).token())
        assert str(error) == f"the key of the token is not an {signed} key"
    finally:
        server.stop()


# The keys


def test_an_unknown_key_id_makes_at_most_one_fetch_within_the_cooldown(verifier, issuer, jwks):
    stranger = Issuer("key-2")
    refused(verifier, stranger.token())
    refused(verifier, stranger.token())
    verifier.verify(issuer.token())
    assert jwks.requests == 1


def test_a_rotated_key_is_accepted_after_the_cooldown(tmp_path, issuer, monkeypatch):
    monkeypatch.setattr("kompany.mcp.tokens.KEYS_COOLDOWN_SECONDS", 0.2)
    server = JwksServer(tmp_path, issuer.jwks)
    try:
        verifier = verifier_of(server)
        verifier.verify(issuer.token())
        rotated = Issuer("key-2")
        server.body = {"keys": issuer.jwks["keys"] + rotated.jwks["keys"]}
        refused(verifier, rotated.token())
        time.sleep(0.3)
        verifier.verify(rotated.token())
        assert server.requests == 2
    finally:
        server.stop()


def test_the_cooldown_is_what_the_module_says():
    assert KEYS_COOLDOWN_SECONDS == 30


def test_cached_keys_keep_working_while_the_endpoint_is_down(verifier, issuer, jwks):
    verifier.verify(issuer.token())
    jwks.stop()
    verifier.verify(issuer.token())


def test_unreachable_keys_are_not_the_fault_of_the_token(verifier, issuer, jwks):
    jwks.stop()
    refused(verifier, issuer.token(), KeysUnavailable)


@pytest.mark.parametrize(
    "status, body",
    [
        (500, {"keys": []}),
        (200, b"not json"),
        (200, b"[1, 2]"),
        (200, {"keys": []}),
        (200, {}),
        (200, {"keys": [{"kty": "oct"}]}),
    ],
)
def test_keys_the_endpoint_does_not_give_are_unavailable(verifier, issuer, jwks, status, body):
    jwks.status, jwks.body = status, body
    refused(verifier, issuer.token(), KeysUnavailable)


def test_a_set_without_a_signing_key_is_unavailable_not_unknown(tmp_path, issuer):
    public = issuer.jwks["keys"][0] | {"use": "enc"}
    server = JwksServer(tmp_path, {"keys": [public]})
    try:
        refused(verifier_of(server), issuer.token(), KeysUnavailable)
    finally:
        server.stop()


def test_a_missing_ca_file_makes_the_keys_unavailable(verifier, issuer, jwks):
    jwks.ca_file.unlink()
    refused(verifier, issuer.token(), KeysUnavailable)


def test_a_certificate_of_another_ca_makes_the_keys_unavailable(verifier, issuer, jwks):
    jwks.use_another_authority()
    refused(verifier, issuer.token(), KeysUnavailable)


def test_a_ca_file_replaced_on_disk_is_used_at_the_next_fetch(verifier, issuer, jwks):
    jwks.use_another_authority()
    refused(verifier, issuer.token(), KeysUnavailable)
    jwks.use_own_authority()
    verifier.verify(issuer.token())
