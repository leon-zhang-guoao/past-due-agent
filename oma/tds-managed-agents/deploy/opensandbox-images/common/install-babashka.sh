#!/bin/sh
set -eu

# Pinned official release assets; hashes obtained from the GitHub release API.
version=1.13.226
case "$(dpkg --print-architecture)" in
  amd64)
    archive_arch=amd64
    checksum=bf89e909c4025edf2d669921c81107435b7244840d8f4306f58439c328a342f9
    ;;
  arm64)
    archive_arch=aarch64
    checksum=85d62914ce1183634e9f81db67ec8e4db41f927ab8caf5b92076da9e46fda679
    ;;
  *) echo 'Babashka profile supports Linux amd64 and arm64 only' >&2; exit 1 ;;
esac

temp_dir="$(mktemp -d)"
trap 'rm -rf "$temp_dir"' EXIT
archive="babashka-${version}-linux-${archive_arch}-static.tar.gz"
curl --fail --silent --show-error --location --retry 3 \
  "https://github.com/babashka/babashka/releases/download/v${version}/${archive}" \
  -o "$temp_dir/$archive"
printf '%s  %s\n' "$checksum" "$temp_dir/$archive" | sha256sum --check -
tar -xzf "$temp_dir/$archive" -C "$temp_dir" bb
install -m 755 "$temp_dir/bb" /usr/local/bin/bb
bb --version
bb /opt/oma-babashka-smoke.clj
