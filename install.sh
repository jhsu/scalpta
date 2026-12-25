#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
set -eu

fail() { printf 'scalpta: %s\n' "$*" >&2; exit 1; }
dir=${SCALPTA_INSTALL_DIR:-"$HOME/.local/bin"}
case "$dir" in /*) ;; *) fail "SCALPTA_INSTALL_DIR must be absolute" ;; esac
case "$#:${1-}" in 0:|1:--source) ;; *) fail "usage: sh install.sh [--source]" ;; esac
[ ! -d "$dir/scalpta" ] || fail "$dir/scalpta is a directory"
mkdir -p "$dir"
stage=$(mktemp -d "$dir/.scalpta.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
trap 'exit 1' HUP INT TERM

if [ "${1-}" = --source ]; then
    command -v blood >/dev/null || fail "Install Blood first: https://github.com/anomalyco/blood"
    (cd "$(dirname "$0")" && blood build scalpta.main -o "$stage/scalpta")
else
    case "$(uname -s):$(uname -m)" in
        Darwin:arm64) platform=macos-arm64 ;;
        Darwin:x86_64) platform=macos-x86_64 ;;
        Linux:x86_64|Linux:amd64) platform=linux-x86_64 ;;
        Linux:aarch64|Linux:arm64) platform=linux-arm64 ;;
        *) fail "No prebuilt binary for $(uname -s) $(uname -m); see https://github.com/jhsu/scalpta#install" ;;
    esac
    base=https://github.com/jhsu/scalpta/releases
    version=${SCALPTA_VERSION:-latest}
    if [ "$version" = latest ]; then
        base=$base/latest/download
    else
        printf '%s\n' "$version" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' || fail "Expected a tag like v0.1.0"
        base=$base/download/$version
    fi
    archive=scalpta-$platform.tar.gz
    fetch() {
        curl -fsSL --proto '=https' --proto-redir '=https' --retry 2 "$base/$1" -o "$stage/$1" ||
            fail "Could not download $1. Check https://github.com/jhsu/scalpta/releases or run sh install.sh --source from a checkout."
    }
    fetch SHA256SUMS
    fetch "$archive"
    expected=$(awk -v file="$archive" '$2 == file {print $1}' "$stage/SHA256SUMS")
    if command -v sha256sum >/dev/null; then
        digest=$(sha256sum < "$stage/$archive")
    elif command -v shasum >/dev/null; then
        digest=$(shasum -a 256 < "$stage/$archive")
    else
        fail "Install sha256sum or shasum to verify the download"
    fi
    [ "$expected" = "${digest%% *}" ] || fail "SHA-256 mismatch for $archive"
    tar -xzf "$stage/$archive" -C "$stage" scalpta
fi

chmod 755 "$stage/scalpta"
"$stage/scalpta" --version
mv -f "$stage/scalpta" "$dir/scalpta"
printf 'Installed %s/scalpta\n' "$dir"
case ":$PATH:" in
    *":$dir:"*) ;;
    *) printf 'Add %s to PATH in your shell profile, then restart the shell.\n' "$dir" ;;
esac
