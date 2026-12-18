"""Offline maintenance with uploads paused. Default is read-only inventory."""
import argparse
import hashlib
import json

from sqlalchemy import select

from app import storage
from app.database import SessionLocal
from app.models import Expense, Income, LedgerEntry


def inspect(name, mode="inventory"):
    old, new = storage.paths(name)
    row = {"legacy": "/uploads/" + name, "key": new.name}
    source, target = (new, old) if mode == "rollback" else (old, new)
    try:
        for path, label in ((old, "legacy_sha256"), (new, "private_sha256")):
            if path.exists() or path.is_symlink():
                data = storage.read_object(path)
                if not storage.verified(name, data):
                    return dict(row, status="invalid")
                row[label] = hashlib.sha256(data).hexdigest()
        if not source.exists() and not target.exists():
            return dict(row, status="missing")
        if not source.exists():
            return dict(row, status="already_at_target")
        if not target.exists():
            if mode == "inventory":
                return dict(row, status="legacy_only")
            storage.write_object(target, storage.read_object(source))
        digest = hashlib.sha256(storage.read_object(target)).hexdigest()
        if digest != hashlib.sha256(storage.read_object(source)).hexdigest():
            return dict(row, status="conflict")
        if mode != "inventory":
            source.unlink()
        return dict(row, status="verified", sha256=digest)
    except OSError:
        return dict(row, status="io_error")


def run(db, mode):
    names = {}
    for model in (Income, Expense, LedgerEntry):
        for url in db.scalars(select(model.attachment_url).where(model.attachment_url.is_not(None))):
            prefix, sep, name = url.rpartition("/uploads/")
            if not sep or not storage.NAME.fullmatch(name):
                yield {"status": "invalid_reference", "table": model.__tablename__}
                continue
            names[name] = names.get(name, 0) + 1
    keys = set()
    for name, count in names.items():
        keys.add(storage.paths(name)[1].name)
        yield inspect(name, mode) if count == 1 else {"status": "ambiguous", "name": name}
    for root, linked in ((storage.LEGACY, names), (storage.PRIVATE, keys)):
        if root.is_dir() and not root.is_symlink():
            for path in root.iterdir():
                if path.name not in linked:
                    yield {"status": "unlinked", "object": path.name}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=["inventory", "migrate", "rollback"], default="inventory")
    with SessionLocal() as session:
        for record in run(session, parser.parse_args().mode):
            print(json.dumps(record))
