#!/bin/sh
set -eu

# Create the image's default Python environment at build time. Dockerfile PATH
# selects its standard python/python3/pip commands after this script completes.
python -m venv /opt/venv
/opt/venv/bin/python -m pip install \
  --disable-pip-version-check --no-cache-dir --only-binary=:all: \
  --require-hashes --no-deps -r /opt/oma-python-business.lock
/opt/venv/bin/python -m pip check
/opt/venv/bin/python /opt/oma-python-business-smoke.py
