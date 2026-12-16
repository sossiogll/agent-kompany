from sqlalchemy import Engine
from sqlalchemy import create_engine as sqlalchemy_create_engine

from kompany.config import Settings


def create_engine(settings: Settings) -> Engine:
    # pre_ping: a pooled connection may have been closed by the server or a failover.
    return sqlalchemy_create_engine(settings.database_url, pool_pre_ping=True)
