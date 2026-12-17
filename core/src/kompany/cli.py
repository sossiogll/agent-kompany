import argparse
import os
import sys
from collections.abc import Mapping, Sequence

from kompany.config import ConfigError, load_settings
from kompany.storage.engine import create_engine
from kompany.storage.migrate import upgrade


def main(argv: Sequence[str] | None = None, environ: Mapping[str, str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="kompany")
    parser.add_subparsers(dest="command", required=True).add_parser(
        "migrate", help="apply database migrations up to head"
    )
    parser.parse_args(argv)

    try:
        settings = load_settings(os.environ if environ is None else environ)
    except ConfigError as error:
        print(f"kompany: {error}", file=sys.stderr)
        return 2

    engine = create_engine(settings)
    try:
        upgrade(engine)
    finally:
        engine.dispose()
    return 0

