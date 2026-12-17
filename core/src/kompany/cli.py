import argparse
import json
import logging
import os
import signal
import sys
import threading
from collections.abc import Mapping, Sequence

import uvicorn
from sqlalchemy import Engine

from kompany.access import issue_setup_code
from kompany.api import create_app, openapi_schema
from kompany.config import (
    ApiSettings,
    ConfigError,
    KagentSettings,
    load_api_settings,
    load_kagent_settings,
    load_settings,
)
from kompany.kagent import HttpKagent
from kompany.runs import run
from kompany.storage.engine import create_engine
from kompany.storage.migrate import upgrade


# How long one request to Kubernetes may take, in seconds: long enough for a slow API server, short enough that an
# attempt against one that does not answer is postponed within the minute.
KAGENT_REQUEST_TIMEOUT = 30


def _serve(settings: ApiSettings, engine: Engine) -> None:
    with engine.begin() as connection:
        code = issue_setup_code(connection)
    if code is not None:
        # Once, on stderr only: the code is a secret that is stored hashed and never logged.
        print(f"Create the owner: POST /api/v1/setup with code {code}", file=sys.stderr, flush=True)
    uvicorn.run(
        create_app(settings, engine),
        host=settings.listen_host,
        port=settings.listen_port,
        # The Host and the client address are not taken from headers a client can forge.
        proxy_headers=False,
        access_log=False,
    )


def _apply_statutes(kagent_settings: KagentSettings, engine: Engine) -> None:
    """Run the worker until SIGTERM or SIGINT, then let it finish what it is doing."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    stop = threading.Event()
    handlers = {number: signal.signal(number, lambda *_: stop.set()) for number in (signal.SIGTERM, signal.SIGINT)}
    try:
        with HttpKagent(
            kagent_settings.api_url,
            kagent_settings.namespace,
            kagent_settings.token_file,
            kagent_settings.ca_file,
            KAGENT_REQUEST_TIMEOUT,
        ) as kagent:
            run(engine, kagent, kagent_settings, stop)
    finally:
        for number, handler in handlers.items():
            signal.signal(number, handler)


def main(argv: Sequence[str] | None = None, environ: Mapping[str, str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="kompany")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("migrate", help="apply database migrations up to head")
    commands.add_parser("api", help="apply migrations and serve the API")
    commands.add_parser("runs", help="apply migrations and apply approved statutes to kagent")
    commands.add_parser("openapi", help="print the OpenAPI schema")
    command = parser.parse_args(argv).command

    if command == "openapi":
        json.dump(openapi_schema(), sys.stdout, indent=2, sort_keys=True)
        sys.stdout.write("\n")
        return 0

    environ = os.environ if environ is None else environ
    try:
        settings = load_api_settings(environ) if command == "api" else load_settings(environ)
        kagent_settings = load_kagent_settings(environ) if command == "runs" else None
    except ConfigError as error:
        print(f"kompany: {error}", file=sys.stderr)
        return 2

    engine = create_engine(settings)
    try:
        upgrade(engine)
        if command == "api":
            _serve(settings, engine)
        elif command == "runs":
            _apply_statutes(kagent_settings, engine)
    finally:
        engine.dispose()
    return 0
