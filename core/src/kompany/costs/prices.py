"""The declared prices and exchange rates: rows are only added, so what a past call cost can always be explained."""
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import Connection, Table, insert
from sqlalchemy.exc import IntegrityError

from kompany import ledger
from kompany.costs.errors import CostError, ErrorCode
from kompany.costs.models import ExchangeRate, ModelPrice
from kompany.storage.tables import exchange_rate, model_price

UNIQUE_VIOLATION = "23505"


def add_price(connection: Connection, price: ModelPrice, added_by: UUID, now: datetime) -> int:
    message = f"{price.model} already has a price from that moment, for the same size of call"
    return _add(connection, model_price, price, added_by, now, CostError(ErrorCode.DUPLICATE_PRICE, message))


def add_rate(connection: Connection, rate: ExchangeRate, added_by: UUID, now: datetime) -> int:
    message = f"{rate.base} to {rate.quote} already has a rate from that moment"
    return _add(connection, exchange_rate, rate, added_by, now, CostError(ErrorCode.DUPLICATE_RATE, message))


def _add(
    connection: Connection,
    table: Table,
    declared: ModelPrice | ExchangeRate,
    added_by: UUID,
    now: datetime,
    duplicate: CostError,
) -> int:
    values: dict[str, Any] = declared.model_dump()
    try:
        # A savepoint, so a duplicate leaves the caller's transaction usable.
        with connection.begin_nested():
            added = connection.execute(
                insert(table).values(**values, added_by=added_by, added_at=now).returning(table.c.id)
            ).scalar_one()
    except IntegrityError as error:
        if error.orig.sqlstate != UNIQUE_VIOLATION:
            raise
        raise duplicate from None
    # As JSON the decimals are strings: the chain keeps the digits that were declared.
    data = {"id": added, "added_by": str(added_by), **declared.model_dump(mode="json")}
    ledger.append(connection, f"costs.{table.name}_added", data)
    return added
