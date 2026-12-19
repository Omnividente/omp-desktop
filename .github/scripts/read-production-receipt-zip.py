"""Read the one bounded receipt entry from an already authenticated archive."""

import io
import json
import math
import stat
import sys
import zipfile


ARCHIVE_LIMIT = 256 * 1024
RECEIPT_LIMIT = 128 * 1024
ENTRY_NAME = "promotion-receipt.json"


def object_without_duplicates(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate key")
        result[key] = value
    return result


def finite_number(text):
    value = float(text)
    if not math.isfinite(value):
        raise ValueError("non-finite number")
    return value


def safe_integer(text):
    value = int(text)
    if abs(value) > (2**53 - 1):
        raise ValueError("unsafe integer")
    return value


def read_receipt(archive):
    with zipfile.ZipFile(io.BytesIO(archive)) as zipped:
        entries = zipped.infolist()
        if len(entries) != 1:
            raise ValueError("expected one receipt entry")
        (entry,) = entries
        if (
            entry.orig_filename != ENTRY_NAME
            or entry.filename != ENTRY_NAME
            or entry.is_dir()
            or stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFREG)
            or entry.external_attr & 0x18  # DOS directory or volume entry.
            or entry.flag_bits & 1  # Encrypted entry.
            or entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
            or not 0 < entry.file_size <= RECEIPT_LIMIT
        ):
            raise ValueError("unexpected archive entry")
        with zipped.open(entry) as stream:
            receipt = stream.read(RECEIPT_LIMIT + 1)
        if len(receipt) != entry.file_size:
            raise ValueError("incorrect entry size")
    parsed = json.loads(
        receipt.decode("utf-8"),
        object_pairs_hook=object_without_duplicates,
        parse_float=finite_number,
        parse_int=safe_integer,
        parse_constant=finite_number,
    )
    if not isinstance(parsed, dict):
        raise ValueError("expected a receipt object")
    return receipt


def main():
    try:
        archive = sys.stdin.buffer.read(ARCHIVE_LIMIT + 1)
        if len(archive) > ARCHIVE_LIMIT:
            raise ValueError("archive exceeds size limit")
        sys.stdout.buffer.write(read_receipt(archive))
        return 0
    except Exception:
        # Never disclose content, paths, or parser diagnostics to the caller.
        return 1


if __name__ == "__main__":
    sys.exit(main())
