#!/bin/sh
# Run from the project root after scripts/release.py builds a native archive.
set -eu
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export SCALPTA_INSTALL_DIR="$work/test bin"
export FIXTURES="$work/assets"
mkdir "$FIXTURES"
cp dist/scalpta-*.tar.gz "$FIXTURES/"
(cd "$FIXTURES" && if command -v sha256sum >/dev/null; then sha256sum *.tar.gz; else shasum -a 256 *.tar.gz; fi) > "$FIXTURES/SHA256SUMS"
cat > "$work/curl" <<'MOCK'
#!/bin/sh
set -eu
while [ "$#" -gt 0 ]; do
    case "$1" in
        https://github.com/jhsu/scalpta/releases/*) file=${1##*/} ;;
        -o) cp "$FIXTURES/$file" "$2"; exit ;;
    esac
    shift
done
exit 1
MOCK
chmod +x "$work/curl"
export PATH="$work:$PATH"
sh install.sh
SCALPTA_VERSION=v0.2.0 sh install.sh
for archive in "$FIXTURES"/*.tar.gz; do printf 'invalid archive' > "$archive"; done
if sh install.sh; then echo "Accepted corrupt archive" >&2; exit 1; fi
"$SCALPTA_INSTALL_DIR/scalpta" doctor
