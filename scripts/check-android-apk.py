"""Check the actual native libraries of an optimized Flutter APK."""

import sys
import zipfile
from pathlib import Path

# ELF class and e_machine for Android's little-endian targets.
TARGETS = {"armeabi-v7a": (1, 40), "arm64-v8a": (2, 183), "x86_64": (2, 62)}
REQUIRED = {"libapp.so", "libflutter.so"}


def check(apk, expected):
    libraries = {}
    with zipfile.ZipFile(apk) as archive:
        for entry in archive.infolist():
            parts = entry.filename.split("/")
            if len(parts) != 3 or parts[0] != "lib" or not parts[2].endswith(".so"):
                continue
            _, abi, name = parts
            names = libraries.setdefault(abi, set())
            if name in names or abi not in TARGETS:
                raise ValueError(f"Unexpected native library {entry.filename}")
            names.add(name)
            with archive.open(entry) as binary:
                header = binary.read(20)
            if len(header) != 20 or header[:4] != b"\x7fELF" or header[5] != 1:
                raise ValueError(f"Invalid ELF header in {entry.filename}")
            if (header[4], int.from_bytes(header[18:20], "little")) != TARGETS[abi]:
                raise ValueError(f"Wrong CPU architecture in {entry.filename}")
    if set(libraries) != expected:
        raise ValueError(f"Expected {sorted(expected)}, found {sorted(libraries)}")
    for abi, names in libraries.items():
        missing = REQUIRED - names
        if missing:
            raise ValueError(f"{abi} missing {sorted(missing)}")
    return {abi: len(names) for abi, names in libraries.items()}


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit("Usage: check-android-apk.py RELEASE.apk ABI [ABI ...]")
    try:
        print(check(Path(sys.argv[1]), set(sys.argv[2:])))
    except (ValueError, OSError, zipfile.BadZipFile) as error:
        sys.exit(f"Android APK check failed: {error}")
