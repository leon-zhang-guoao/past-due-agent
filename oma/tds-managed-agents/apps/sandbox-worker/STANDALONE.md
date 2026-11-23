# OMA Sandbox Worker standalone distribution

This source-free artifact runs an OMA sandbox worker without a checkout of
the OMA repository or `pnpm`. It requires Node.js 22+ and either an installed
OpenShell CLI or access to an OpenSandbox Server.

## Build the artifact

The source tree pins `@nvidia/openshell-sdk` to `0.0.111`; its tarball is
locked in `pnpm-lock.yaml`. This package is served by GitHub Packages. The
project `.npmrc` routes only the `@nvidia` scope there; other packages keep
using npmjs.

Before installing dependencies, authenticate locally with a GitHub personal
access token (classic) with `read:packages`:

```bash
npm login --scope=@nvidia --auth-type=legacy --registry=https://npm.pkg.github.com
# Enter your GitHub username; use the token as the password.
pnpm --filter @open-managed-agents/sandbox-worker... install --frozen-lockfile
```

Keep authentication in your user npm configuration or CI secret store. Never
commit a token to the project `.npmrc` or put it in a worker runtime env file.
GitHub Packages download credentials are separate from OpenShell gateway
credentials. CI builds can provide a temporary npm user config referencing a
secret environment variable. Keep the pinned SDK version aligned with the
gateway release; do not upgrade to the latest SDK as an installation workaround.

Official installation reference:
[OpenShell TypeScript SDK](https://github.com/NVIDIA/OpenShell/blob/main/sdk/typescript/README.md).

On a Linux CI/release host with the OMA repository and dependencies installed:

```bash
pnpm --filter @open-managed-agents/sandbox-worker package:standalone
```

This writes `release/oma-sandbox-worker-<version>-linux-x64.tar.gz` and a
SHA-256 sidecar file. Verify the checksum before copying it to the worker host.

## Install on a worker host

### Install without sudo (for an unprivileged account)

This mode installs the artifact, configuration, and systemd unit under the
current user's home directory. Run commands as the account that will own the
worker (for example, `nifi`):

```bash
WORKER_PACKAGE=oma-sandbox-worker-<version>-linux-x64.tar.gz
sha256sum -c "$WORKER_PACKAGE.sha256"
WORKER_DIR=$(tar -tzf "$WORKER_PACKAGE" | sed -n '1s:/$::p')
mkdir -p "$HOME/oma/sandbox-worker/releases" "$HOME/.config/oma/sandbox-worker" \
  "$HOME/.config/systemd/user"
tar -xzf "$WORKER_PACKAGE" -C "$HOME/oma/sandbox-worker/releases"
ln -sfn "$HOME/oma/sandbox-worker/releases/$WORKER_DIR" "$HOME/oma/sandbox-worker/current"
install -m 600 "$HOME/oma/sandbox-worker/current/examples/worker-opensandbox.env.example" \
  "$HOME/.config/oma/sandbox-worker/worker-aio-uat.env"
${EDITOR:-vi} "$HOME/.config/oma/sandbox-worker/worker-aio-uat.env"
install -m 644 "$HOME/oma/sandbox-worker/current/systemd/sandbox-worker-standalone-user@.service" \
  "$HOME/.config/systemd/user/sandbox-worker-standalone@.service"
systemctl --user daemon-reload
systemctl --user enable --now sandbox-worker-standalone@worker-aio-uat
```

For the NVIDIA SDK backend, copy `worker-openshell-sdk.env.example` instead.
The user unit uses paths under `$HOME`; edit its `WorkingDirectory` and
`ExecStart` if the artifact lives elsewhere, such as `/webapp/oma/sandbox-worker`.
That location must be readable and executable by `nifi`. Keep the env file
private (`chmod 600`).

Inspect the instance and logs without sudo:

```bash
systemctl --user status sandbox-worker-standalone@worker-aio-uat --no-pager
systemctl --user list-units 'sandbox-worker-standalone@*' --all
journalctl --user -u sandbox-worker-standalone@worker-aio-uat -n 50 --no-pager
```

`systemctl --user` requires the user's systemd session bus. To keep it running
after logout or reboot, an administrator may need to enable lingering once
(`loginctl enable-linger nifi`). If that cannot be arranged, use an approved
user-level process supervisor or run the worker in the foreground.

### System-wide install (requires an administrator)

The `/opt` and `/etc` layout below is administrator-managed. The `nifi` user
cannot install or manage it without the relevant privileges.

```bash
sudo mkdir -p /opt/openma /etc/oma/sandbox-worker
sudo tar -xzf oma-sandbox-worker-<version>-linux-x64.tar.gz -C /opt/openma
sudo ln -sfn /opt/openma/oma-sandbox-worker-<version> /opt/openma/sandbox-worker
sudo cp /opt/openma/sandbox-worker/examples/worker-opensandbox.env.example \
  /etc/oma/sandbox-worker/worker-a.env
sudo cp /opt/openma/sandbox-worker/systemd/sandbox-worker-standalone@.service \
  /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now sandbox-worker-standalone@worker-a
```

For the NVIDIA SDK backend, copy `worker-openshell-sdk.env.example` instead.

Edit the instance environment file before starting. It needs
`OMA_BASE_URL`, `OMA_ENVIRONMENT_ID`, `OMA_ENVIRONMENT_KEY`,
`OMA_WORKER_NAME`, and provider-specific variables.

For OpenShell CLI mode (the default), the `openshell` CLI must be in the
service user's `PATH` and the configured gateway/policy must be reachable.
Set `OMA_OPENSHELL_BACKEND=sdk` to use the bundled `@nvidia/openshell-sdk`
instead: configure `OPENSHELL_GATEWAY_URL` and either mTLS certificate file
paths (`OPENSHELL_SDK_CLIENT_CERT_FILE` plus `OPENSHELL_SDK_CLIENT_KEY_FILE`)
or a gateway bearer token. SDK mode removes the CLI installation requirement,
but the OpenShell gateway remains the sandbox control plane and must be
network-reachable from the worker. For OpenSandbox, the worker needs network
access to `OPENSANDBOX_URL`; its API key is separate from the OMA Environment
key.

## Compatibility and rollback

The standalone artifact intentionally uses the same Environment Work protocol
as the source-tree worker. Keep the worker artifact aligned with the OMA server
release until protocol version negotiation is introduced. To roll back a
system-wide install, point the `/opt/openma/sandbox-worker` symlink to the
previous extracted directory and restart its systemd instance. For the
unprivileged install, update `$HOME/oma/sandbox-worker/current` and run
`systemctl --user restart sandbox-worker-standalone@<instance>`.
