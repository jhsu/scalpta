"""Build a native Scalpta release archive on a GitHub-hosted runner."""
import hashlib
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile

BLOOD = "0.0.23"
# https://github.com/anomalyco/blood/releases/download/v0.0.23/SHA256SUMS.txt
HASHES = {
    "macos-arm64": "f211878a859e2c230a952092a10b07979783afc18d68ab321f4ea927c3e34355",
    "linux-x86_64": "22bc7b4896607dfc0d69dab91db54416b94367b81646e77d12054f682866ec9a",
    "linux-arm64": "d91624e00ac7560d213b17b6e0e44bd147710971a15a4fbd6985bf6efb506d7e",
    "windows-x86_64": "5db3eb5c56217271f373b0000e5e6f8943a2eb22bf043af9d9da8aa95a2869dc",
}


def run(*cmd, **kwargs):
    return subprocess.run(cmd, check=True, text=True, **kwargs)


def compiler(host, temp):
    windows = host.startswith("windows")
    archive = temp / (f"blood-{BLOOD}-{host}" + (".zip" if windows else ".tar.gz"))
    url = f"https://github.com/anomalyco/blood/releases/download/v{BLOOD}/{archive.name}"
    run("curl", "-fsSL", "--retry", "3", "-o", archive, url)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != HASHES[host]:
        sys.exit("Blood checksum mismatch")
    shutil.unpack_archive(archive, temp)
    if windows:
        os.environ["BLOOD_STD_STORE"] = str(temp / "share/blood/std-store")
        return temp / "bin/blood.exe"
    return temp / "blood"


def build(target, temp):
    intel_mac = target == "macos-x86_64"
    host = "macos-arm64" if intel_mac else target
    arch = {"amd64": "x86_64", "aarch64": "arm64"}.get(platform.machine().lower(), platform.machine().lower())
    system = {"Darwin": "macos", "Linux": "linux", "Windows": "windows"}[platform.system()]
    if host != f"{system}-{arch}":
        sys.exit(f"Expected {host} runner, got {system}-{arch}")
    blood = compiler(host, temp)
    os.environ["BLOOD_CPU"] = "generic"
    run(blood, "check")
    run(blood, "test")
    exe = temp / ("scalpta.exe" if system == "windows" else "scalpta")
    flags = ["--target", "x86_64-apple-darwin", "--lto", "full"] if intel_mac else []
    run(blood, "build", "scalpta.main", *flags, "-o", exe)
    version = run(exe, "--version", capture_output=True).stdout.split()[1]
    if os.getenv("GITHUB_REF_TYPE") == "tag" and os.environ["GITHUB_REF_NAME"] != f"v{version}":
        sys.exit(f"Tag must match v{version}")
    run(exe, "doctor")
    run(exe, "eval", "--strict", input="cube = box(1,1,1)\n")
    files = [exe, Path("LICENSE"), Path("SCULTA-LICENSE"), Path("README.md"), Path("skills/scalpta/SKILL.md")]
    Path("dist").mkdir(exist_ok=True)
    if system == "windows":
        with zipfile.ZipFile(f"dist/scalpta-{target}.zip", "w", zipfile.ZIP_DEFLATED) as out:
            for path in files:
                out.write(path, path.name)
    else:
        with tarfile.open(f"dist/scalpta-{target}.tar.gz", "w:gz") as out:
            for path in files:
                out.add(path, path.name)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        build(sys.argv[1], Path(directory))
