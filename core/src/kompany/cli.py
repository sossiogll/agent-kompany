import argparse
import json
import os
import sys
from collections.abc import Mapping, Sequence

import uvicorn
from sqlalchemy import Engine

from kompany.access import issue_setup_code
from kompany.api import create_app, openapi_schema
from kompany.config import ApiSettings, ConfigError, load_api_settings, load_settings
from kompany.storage.engine import create_engine
from kompany.storage.migrate import upgrade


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


def main(argv: Sequence[str] | None = None, environ: Mapping[str, str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="kompany")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("migrate", help="apply database migrations up to head")
    commands.add_parser("api", help="apply migrations and serve the API")
    commands.add_parser("openapi", help="print the OpenAPI schema")
    command = parser.parse_args(argv).command

    if command == "openapi":
        json.dump(openapi_schema(), sys.stdout, indent=2, sort_keys=True)
        sys.stdout.write("\n")
        return 0

    environ = os.environ if environ is None else environ
    try:
        settings = load_api_settings(environ) if command == "api" else load_settings(environ)
    except ConfigError as error:
        print(f"kompany: {error}", file=sys.stderr)
        return 2

    engine = create_engine(settings)
    try:
        upgrade(engine)
        if command == "api":
            _serve(settings, engine)
    finally:
        engine.dispose()
    return 0
