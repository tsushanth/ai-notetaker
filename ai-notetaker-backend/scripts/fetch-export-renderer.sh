#!/bin/sh
# Fetches what the PDF export needs: the Typst program and the fonts (every file pinned by SHA-256 in
# src/services/noteExport/fonts.sha256). The Docker build runs it; for local use:
#   sh scripts/fetch-export-renderer.sh ~/.cache/scribeai-export && export EXPORT_RENDERER_DIR=~/.cache/scribeai-export
# Files that are already there and correct are kept. Nothing here sends anything about notes or users.
set -eu
DEST=${1:?usage: fetch-export-renderer.sh <directory>}
MANIFEST=$(cd "$(dirname "$0")/.." && pwd)/src/services/noteExport/fonts.sha256
TYPST_VERSION=v0.15.1
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) TARGET=x86_64-unknown-linux-musl; SUM=a6d077d0a95eed5a2eba715b2dae06be954f624ccbf85758a03f389ded33118c ;;
  Linux-aarch64) TARGET=aarch64-unknown-linux-musl; SUM=5aa8d74a3d906e60ea12a66ac2f37f8eef1b14cbad7182a745e393a10c23dcee ;;
  Darwin-arm64) TARGET=aarch64-apple-darwin; SUM=48f62ed034aa3a7978309579ac6ca00045e2ef0da73114e8af27cfd8e74dc05a ;;
  *) echo "no pinned Typst build for $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac
sha() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
get() { # url file sha256
  [ -f "$2" ] && [ "$(sha "$2")" = "$3" ] && return 0
  for try in 1 2 3; do
    if { if command -v curl >/dev/null; then curl -fsSL -o "$2.part" "$1"; else wget -q -O "$2.part" "$1"; fi; } && [ "$(sha "$2.part")" = "$3" ]; then
      mv "$2.part" "$2"; return 0
    fi
    sleep "$try"
  done
  rm -f "$2.part"; echo "download failed or wrong checksum: $1" >&2; exit 1
}
mkdir -p "$DEST/fonts"
if [ "$(cat "$DEST/typst.version" 2>/dev/null)" != "$TYPST_VERSION" ]; then
  get "https://github.com/typst/typst/releases/download/$TYPST_VERSION/typst-$TARGET.tar.xz" "$DEST/typst.tar.xz" "$SUM"
  tar -xJf "$DEST/typst.tar.xz" -C "$DEST"
  mv "$DEST/typst-$TARGET/typst" "$DEST/typst"
  mv "$DEST/typst-$TARGET/LICENSE" "$DEST/LICENSE-typst"
  mv "$DEST/typst-$TARGET/NOTICE" "$DEST/NOTICE-typst"
  rm -rf "$DEST/typst-$TARGET" "$DEST/typst.tar.xz"
  echo "$TYPST_VERSION" > "$DEST/typst.version"
fi
while read -r sum name url; do
  case "$sum" in ''|\#*) continue ;; esac
  get "$url" "$DEST/fonts/$name" "$sum"
done < "$MANIFEST"
echo "export renderer ready in $DEST"
