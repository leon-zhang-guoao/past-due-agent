#!/bin/bash
set -euo pipefail
# Uses only a blank page; does not need a business URL or credentials.
test "$(id -u)" -ne 0
sshpass -V >/dev/null
command -v sftp >/dev/null
playwright-cli --version
playwright-cli --help >/dev/null
check_dir=$(mktemp -d "${TMPDIR:-/tmp}/oma-cli-smoke.XXXXXX")
cd "$check_dir"
cleanup() {
  playwright-cli -s=oma-cli-smoke close >/dev/null 2>&1 || true
  rm -rf "$check_dir"
}
trap cleanup EXIT
playwright-cli -s=oma-cli-smoke open about:blank
playwright-cli -s=oma-cli-smoke run-code 'async page => { await page.setContent("<button>Verify</button>"); await page.getByRole("button", { name: "Verify" }).click(); if (await page.getByRole("button").count() !== 1) throw new Error("CLI assertion failed"); }'
playwright-cli -s=oma-cli-smoke snapshot > snapshot.txt
rg -q Verify snapshot.txt
playwright-cli -s=oma-cli-smoke screenshot --filename=verified.png
test -s verified.png
printf 'OMA Playwright CLI smoke passed\n'
