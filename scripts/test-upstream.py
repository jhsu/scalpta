#!/usr/bin/env python3
"""Run literal eval_strict examples from a local Sculta checkout.

This extracts raw-string arguments, not Rust assertions or generated cases.
Each script runs in a fresh process without file imports.
"""
import argparse
import json
import re
import subprocess
import sys
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path, nargs="?", default=Path("../sculta"))
    parser.add_argument("--bin", type=Path, default=Path("./scalpta"))
    parser.add_argument("--timeout", type=float, default=15.0)
    args = parser.parse_args()
    tests = args.upstream / "crates/sculta-lang/tests"
    pattern = re.compile(r'\beval_strict\(\s*r(?P<hash>#+)"(.*?)"(?P=hash)\s*[,)]', re.S)
    total = 0
    errors = 0
    for path in sorted(tests.glob("*.rs")):
        text = path.read_text()
        for sample in pattern.finditer(text):
            total += 1
            location = f"{path.name}:{text.count(chr(10), 0, sample.start()) + 1}"
            try:
                result = subprocess.run(
                    [args.bin.resolve(), "eval", "--strict", "--no-fs", "--json"],
                    input=sample.group(2), text=True, capture_output=True, timeout=args.timeout,
                )
                if result.returncode or not json.loads(result.stdout)["ok"]:
                    raise ValueError((result.stderr or result.stdout)[:400])
            except (ValueError, KeyError, subprocess.TimeoutExpired) as exc:
                print(f"{location}: {exc}", file=sys.stderr)
                errors += 1
    if not total:
        parser.error(f"no literal eval_strict examples found in {tests}")
    print(f"{total - errors}/{total} strict-mode scripts passed")
    return int(bool(errors))


if __name__ == "__main__":
    sys.exit(main())
