#!/bin/sh
set -eu

# pnpm verifies every lockfile entry, including private packages outside the
# selected workspace graph. Read registry credentials from BuildKit only.
token_file=/run/secrets/nvidia_packages_read_token
if [ ! -s "$token_file" ]; then
  echo "Missing private package read token. Export NODE_AUTH_TOKEN before building with Docker Compose." >&2
  exit 1
fi

# Restrict only the credential file. pnpm must retain the caller's umask so
# dependencies built as root remain readable by the runtime's node user.
npmrc_file=$(umask 077; mktemp)
trap 'rm -f "$npmrc_file"' EXIT
printf '//npm.pkg.github.com/:_authToken=%s\n' "$(cat "$token_file")" > "$npmrc_file"
# pnpm 11 accepts credentials from user config; project config is untrusted.
export NPM_CONFIG_USERCONFIG="$npmrc_file"
pnpm install --frozen-lockfile --prod=false "$@"
