"""The check of the token an agent session presents: who signed it, for whom, and until when.

Only the signature and the claims are checked here; which Agent the token belongs to is for kagent to say.
"""
import ssl

import jwt

# What the installer of kagent signs with: ES256 up to 1.0, ES384 from 1.1. An installation that upgrades keeps its key,
# and publishes both while it moves from one to the other.
ALGORITHMS = ("ES256", "ES384")
# kagent's own limit on a token: a longer one is not one of its, and is not parsed.
MAX_TOKEN_LENGTH = 131072
# Clocks of the IdP and of the core differ a little.
LEEWAY_SECONDS = 30
REQUIRED_CLAIMS = ["exp", "iat", "nbf", "iss", "aud", "sub"]
# The keys change rarely: a set is kept for five minutes, and a token with a key id the set does not hold, which may be a
# key just rotated in or garbage from anybody, makes the core fetch again at most once every 30 seconds.
KEYS_LIFESPAN_SECONDS = 300
KEYS_COOLDOWN_SECONDS = 30
# The IdP lives in the cluster: it answers at once or not at all, and a request waits on it.
KEYS_TIMEOUT_SECONDS = 5


class TokenError(Exception):
    """The token is not valid. The message never holds the token."""


class KeysUnavailable(Exception):
    """The keys of the issuer cannot be read, which is not the fault of whoever sent the token."""


class _Keys(jwt.PyJWKClient):
    def __init__(self, jwks_url: str, ca_file: str) -> None:
        super().__init__(
            jwks_url,
            cache_jwk_set=True,
            lifespan=KEYS_LIFESPAN_SECONDS,
            cooldown_duration=KEYS_COOLDOWN_SECONDS,
            timeout=KEYS_TIMEOUT_SECONDS,
        )
        self._ca_file = ca_file

    def fetch_data(self) -> object:
        # The cluster rotates its CA and rewrites the file; a fetch is rare, so the file is read again each time.
        try:
            self.ssl_context = ssl.create_default_context(cafile=self._ca_file)
            return super().fetch_data()
        except Exception as error:
            # Whatever goes wrong reading the set is the issuer's or the network's: the library lets a malformed key
            # escape as a KeyError, and no token takes part. Not chained: the error text may quote what the endpoint sent.
            raise KeysUnavailable(f"the keys of the issuer cannot be read: {type(error).__name__}") from None


class TokenVerifier:
    def __init__(self, issuer: str, audience: str, jwks_url: str, ca_file: str) -> None:
        self._issuer = issuer
        self._audience = audience
        self._keys = _Keys(jwks_url, ca_file)

    def verify(self, token: str) -> None:
        """Return when `token` is valid; raise `TokenError` when it is not and `KeysUnavailable` when that cannot be told."""
        if len(token) > MAX_TOKEN_LENGTH:
            raise TokenError("the token is too long")
        try:
            header = jwt.get_unverified_header(token)
            algorithm, key_id = header.get("alg"), header.get("kid")
            if algorithm not in ALGORITHMS or not isinstance(key_id, str) or not key_id:
                raise TokenError(f"the token must name its key and be signed with {' or '.join(ALGORITHMS)}")
            key = self._key(key_id)
            # The key says how it signs, not the token.
            if key.algorithm_name != algorithm:
                raise TokenError(f"the key of the token is not an {algorithm} key")
            jwt.decode(
                token,
                key,
                algorithms=[algorithm],
                issuer=self._issuer,
                audience=self._audience,
                leeway=LEEWAY_SECONDS,
                options={"require": REQUIRED_CLAIMS},
            )
        except jwt.InvalidTokenError as error:
            # Not chained: some of these messages quote the claims.
            raise TokenError(f"the token is not valid: {type(error).__name__}") from None

    def _key(self, key_id: str) -> jwt.PyJWK:
        try:
            return self._keys.get_signing_key(key_id)
        except jwt.PyJWKClientError:
            pass
        # The library raises the same error for a key the set lacks and for a set with no signing key at all; only
        # the second says the issuer is at fault, and asking for the keys of the set tells them apart.
        try:
            self._keys.get_signing_keys()
        except jwt.PyJWKClientError:
            raise KeysUnavailable("the issuer publishes no signing key") from None
        raise TokenError("the key of the token is unknown")
