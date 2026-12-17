import asyncio
import json

import pytest

from kompany.api.body_limit import LimitRequestBody

LIMIT = 10


class Recorder:
    """An application that reads the whole body and records what it saw and what it answered."""

    def __init__(self) -> None:
        self.body = None

    async def __call__(self, scope, receive, send):
        body = b""
        while True:
            message = await receive()
            body += message.get("body", b"")
            if not message.get("more_body", False):
                break
        self.body = body
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok"})


def call(app, chunks: list[bytes], declared: int | None = None):
    return asyncio.run(_call(app, chunks, declared))


async def _call(app, chunks: list[bytes], declared: int | None):
    headers = [] if declared is None else [(b"content-length", str(declared).encode())]
    scope = {"type": "http", "method": "POST", "path": "/", "headers": headers}
    queue = [
        {"type": "http.request", "body": chunk, "more_body": index < len(chunks) - 1} for index, chunk in enumerate(chunks)
    ]
    consumed = []

    async def receive():
        message = queue.pop(0) if queue else {"type": "http.disconnect"}
        consumed.append(message)
        return message

    sent = []

    async def send(message):
        sent.append(message)

    await app(scope, receive, send)
    status = sent[0]["status"]
    body = b"".join(message.get("body", b"") for message in sent[1:])
    return status, body, len(consumed)


@pytest.fixture
def inner():
    return Recorder()


@pytest.fixture
def limited(inner):
    return LimitRequestBody(inner, LIMIT)


def test_a_body_at_the_limit_goes_through_unchanged(limited, inner):
    assert (call(limited, [b"12345", b"67890"], declared=10))[:2] == (200, b"ok")
    assert inner.body == b"1234567890"


def test_a_declared_length_over_the_limit_is_refused_before_reading(limited, inner):
    status, body, consumed = call(limited, [b"x"], declared=LIMIT + 1)
    assert (status, json.loads(body)["error"]["code"], consumed, inner.body) == (413, "request_too_large", 0, None)


def test_a_body_without_a_length_is_counted(limited, inner):
    status, body, _ = call(limited, [b"123456", b"78901"])
    assert (status, json.loads(body)["error"]["code"], inner.body) == (413, "request_too_large", None)


def test_a_body_larger_than_its_declared_length_is_counted(limited, inner):
    status, _, _ = call(limited, [b"123456", b"78901"], declared=3)
    assert (status, inner.body) == (413, None)


def test_anything_but_http_goes_through(inner):
    called = []

    async def app(scope, receive, send):
        called.append(scope["type"])

    asyncio.run(LimitRequestBody(app, LIMIT)({"type": "lifespan"}, None, None))
    assert called == ["lifespan"]
