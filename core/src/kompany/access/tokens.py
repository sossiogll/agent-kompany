import hashlib
import secrets


def new_secret() -> str:
    return secrets.token_urlsafe(32)


def hash_secret(secret: str) -> str:
    """What is stored of a setup code or a session token: it is already random, so a plain digest is enough."""
    return hashlib.sha256(secret.encode()).hexdigest()
