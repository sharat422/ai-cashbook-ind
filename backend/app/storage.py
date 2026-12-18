"""Opaque legacy references. Neither storage directory is web mounted."""
import hashlib
import os
import re
import uuid
from pathlib import Path

from fastapi import HTTPException, UploadFile

from .config import settings

LEGACY = Path.cwd() / "uploads"
PRIVATE = Path(os.environ.get("PRIVATE_RECEIPT_DIR", "private-receipts")).absolute()
LIMIT = 10 * 1024 * 1024
NAME = re.compile(r"[0-9a-f]{32}\.(jpg|jpeg|png|pdf|webp|heic)")
MIME = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png",
        "pdf": "application/pdf", "webp": "image/webp", "heic": "image/heic"}


def paths(name: str) -> tuple[Path, Path]:
    if not NAME.fullmatch(name):
        raise ValueError("Invalid object name")
    key = hashlib.sha256(name.encode("ascii")).hexdigest()
    return LEGACY / name, PRIVATE / key


def verified(name: str, data: bytes) -> bool:
    ext = name.rsplit(".", 1)[-1]
    return 0 < len(data) <= LIMIT and {
        "jpg": data.startswith(b"\xff\xd8\xff"),
        "jpeg": data.startswith(b"\xff\xd8\xff"),
        "png": data.startswith(b"\x89PNG\r\n\x1a\n"),
        "pdf": data.startswith(b"%PDF-"),
        "webp": data.startswith(b"RIFF") and data[8:12] == b"WEBP",
        "heic": data[4:8] == b"ftyp" and data[8:12] in
                (b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"msf1"),
    }.get(ext, False)


def read_object(path: Path) -> bytes:
    if path.parent.is_symlink() or path.is_symlink() or not path.is_file():
        raise FileNotFoundError
    with path.open("rb") as handle:
        return handle.read(LIMIT + 1)


def write_object(path: Path, data: bytes) -> None:
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if path.parent.is_symlink():
        raise OSError("Unsafe storage directory")
    with os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY |
                           getattr(os, "O_BINARY", 0), 0o600), "wb") as out:
        out.write(data)


def save_upload(file: UploadFile | None) -> str | None:
    if file is None:
        return None
    ext = Path(file.filename or "").suffix.lower()
    content = file.file.read(LIMIT + 1)
    if len(content) > LIMIT:
        raise HTTPException(413, "Attachments must be 10 MB or smaller.")
    name = f"{uuid.uuid4().hex}{ext}"
    if not NAME.fullmatch(name) or not verified(name, content):
        raise HTTPException(422, "Upload a valid JPEG, PNG, WebP, HEIC or PDF file.")
    write_object(paths(name)[1], content)
    return f"{settings.public_base_url.rstrip('/')}/uploads/{name}"
