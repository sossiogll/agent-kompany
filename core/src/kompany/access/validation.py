from kompany.access.errors import AccessError, ErrorCode

MIN_PASSWORD_LENGTH = 12
MAX_PASSWORD_LENGTH = 1024


def normalize_email(email: str) -> str:
    return email.strip().lower()


def validate_email(email: str) -> str:
    """Return the normalized email; the only proof of an address is a message sent to it, so the check stays minimal."""
    normalized = normalize_email(email)
    local, _, domain = normalized.partition("@")
    if not local or not domain or "@" in domain or any(character.isspace() for character in normalized):
        raise AccessError(ErrorCode.INVALID_EMAIL, "the email must have a single @ and no spaces")
    return normalized


def validate_password(password: str) -> None:
    if len(password) < MIN_PASSWORD_LENGTH:
        raise AccessError(ErrorCode.WEAK_PASSWORD, f"the password must have at least {MIN_PASSWORD_LENGTH} characters")
    if len(password) > MAX_PASSWORD_LENGTH:
        raise AccessError(ErrorCode.INVALID_PASSWORD, f"the password must have at most {MAX_PASSWORD_LENGTH} characters")


def validate_name(name: str) -> str:
    stripped = name.strip()
    if not stripped:
        raise AccessError(ErrorCode.INVALID_NAME, "the name must not be empty")
    return stripped
