"""Offline additive migration. Preserve populated tables on rollback."""
import argparse

from sqlalchemy import inspect, select

from app.database import engine
from app.models import GstStockLine


def migrate(connection, action):
    table = GstStockLine.__table__
    if action == "up":
        table.create(connection, checkfirst=True)
    elif action == "down":
        if inspect(connection).has_table(table.name):
            if connection.scalar(select(table.c.id).limit(1)):
                raise RuntimeError("Stock links exist. Disable GST_STOCK_ENABLED and retain the table.")
            table.drop(connection)
    else:
        raise ValueError(action)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["up", "down"])
    args = parser.parse_args()
    with engine.begin() as connection:
        migrate(connection, args.action)
