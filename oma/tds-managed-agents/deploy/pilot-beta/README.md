# OMA Pilot Beta deployment (Linux x86_64)

This bundle contains deployment configuration only. The OMA server and vault
are prebuilt `linux/amd64` images published to GitHub Container Registry
(GHCR). The VM does not need the OMA source tree, Node.js, pnpm, or a local
image build.

## Requirements

- Linux x86_64 VM with Docker Engine and the Docker Compose plugin
- Network access to `ghcr.io`
- For private GHCR packages, a GitHub credential with `read:packages`
- Stable secrets and an Anthropic-compatible model API key

The workflow publishes packages as private by default. An administrator can
grant the VM's GitHub identity/package credential read access, or explicitly
make the packages public if that fits the deployment's access policy. A Git
clone SSH key does not automatically authenticate Docker to GHCR.

## First install

Extract the release bundle and enter its directory. Create a private runtime
configuration from the supplied template:

```bash
cp .env.example .env
chmod 600 .env
${EDITOR:-vi} .env
```

Set `ANTHROPIC_API_KEY`, generate strong stable values for
`BETTER_AUTH_SECRET` and `PLATFORM_ROOT_SECRET`, and set the public URL. Keep
the exact versioned image references supplied in the template.

For private packages, authenticate once on the VM. Use a GitHub classic
token with `read:packages`; do not put it in `.env` or the release bundle:

```bash
printf '%s' "$GHCR_READ_TOKEN" | docker login ghcr.io \
  --username YOUR_GITHUB_USERNAME --password-stdin
unset GHCR_READ_TOKEN
```

Prepare the persistent data directory before starting either service:

```bash
mkdir -p data
docker compose -f docker-compose.deployment.yml pull
docker compose -f docker-compose.deployment.yml run --rm --no-deps \
  --user 0 --entrypoint sh oma-server -c \
  'chown -R node:node /app/data && chmod u+rwx /app/data'
```

Both services run as the image's `node` user. The `./data` bind mount
replaces the image's prepared `/app/data` directory, so the host directory
must allow that user to write databases, SQLite journal files, and vault
certificates. The one-off command above changes ownership only within the
mounted data directory and does not require host `sudo`. For existing
installations, stop the services and back up the data before changing
ownership. Use the existing data directory when upgrading.

For an Nginx TLS reverse proxy on this VM, set `PUBLIC_BASE_URL` to the public
HTTPS URL (for example `https://oma.example.com`). The Compose file binds the
OMA Server port to `127.0.0.1` only, so public traffic should enter through the
proxy. Point the DNS A/AAAA record at this VM and have an administrator
install/configure Nginx and provision a certificate before enabling the HTTPS
server block below. Replace the hostname and certificate paths with the real
values:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name oma.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name oma.example.com;

    ssl_certificate     /etc/letsencrypt/live/oma.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/oma.example.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;

    client_max_body_size 100m;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $http_connection;

        proxy_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

After the certificate and Nginx site are installed, validate and reload Nginx
using the VM's approved admin process. Then start or restart OMA and verify
both the local upstream and public HTTPS endpoint:

```bash
docker compose -f docker-compose.deployment.yml up -d
curl --fail http://127.0.0.1:8787/health
curl --fail https://oma.example.com/health
```

Keep inbound firewall access to ports 80/443 as required for HTTP redirect,
certificate renewal, and HTTPS. Port 8787 is loopback-only in this deployment.

Start the services and check health:

```bash
docker compose -f docker-compose.deployment.yml pull
docker compose -f docker-compose.deployment.yml up -d
docker compose -f docker-compose.deployment.yml ps
curl --fail http://127.0.0.1:8787/health
```

OMA data is stored under `./data`; keep it on persistent storage and include
it in the VM backup plan. The bundle includes a standalone x86_64
`sandbox-worker` artifact, but not the OpenSandbox service. Configure that
service, deploy the worker, then create an isolated OMA Environment and its
worker key before using isolated sessions. The template selects external mode
and keeps unsafe local subprocess execution disabled.

### Install the standalone worker

Run these steps on the worker VM (it can be the same Linux VM as OMA). The
worker host needs Node.js 22+ and network access to OMA and OpenSandbox.
The worker can run as an ordinary Linux user; these instructions keep its
binary and credentials in that user's home directory and do not use `sudo`.

```bash
WORKER_PACKAGE=$(find . -maxdepth 1 -name 'oma-sandbox-worker-*-linux-x64.tar.gz' -print -quit)
sha256sum -c "$WORKER_PACKAGE.sha256"
WORKER_DIR=$(tar -tzf "$WORKER_PACKAGE" | sed -n '1s:/$::p')
mkdir -p "$HOME/oma/sandbox-worker/releases" "$HOME/.config/oma/sandbox-worker"
tar -xzf "$WORKER_PACKAGE" -C "$HOME/oma/sandbox-worker/releases"
ln -sfn "$HOME/oma/sandbox-worker/releases/$WORKER_DIR" \
  "$HOME/oma/sandbox-worker/current"
install -m 600 "$HOME/oma/sandbox-worker/current/examples/worker-opensandbox.env.example" \
  "$HOME/.config/oma/sandbox-worker/worker-a.env"
${EDITOR:-vi} "$HOME/.config/oma/sandbox-worker/worker-a.env"
```

Create an OMA Environment and worker key using the OMA API. Put the resulting
`OMA_BASE_URL`, `OMA_ENVIRONMENT_ID`, and `OMA_ENVIRONMENT_KEY` in
`$HOME/.config/oma/sandbox-worker/worker-a.env`, along with `OMA_WORKER_NAME`,
`OPENSANDBOX_URL`, and `OPENSANDBOX_API_KEY`. Keep that file private. To run
the worker in the foreground, use:

```bash
"$HOME/oma/sandbox-worker/current/bin/oma-sandbox-worker" \
  "$HOME/.config/oma/sandbox-worker/worker-a.env"
```

To run it as a user-level systemd service, create the unit file directly:

```bash
mkdir -p "$HOME/.config/systemd/user"
cat > "$HOME/.config/systemd/user/oma-sandbox-worker@.service" <<'EOF'
[Unit]
Description=Open Managed Agents sandbox worker (%i)
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h/oma/sandbox-worker/current
ExecStart=%h/oma/sandbox-worker/current/bin/oma-sandbox-worker %h/.config/oma/sandbox-worker/%i.env
Restart=always
RestartSec=5
KillSignal=SIGTERM
TimeoutStopSec=30
UMask=0077

[Install]
WantedBy=default.target
EOF
```

Then load and start the instance:

```bash
systemctl --user daemon-reload
systemctl --user enable --now oma-sandbox-worker@worker-a
systemctl --user status oma-sandbox-worker@worker-a --no-pager
```

User-level systemd may stop services after logout or reboot unless the VM is
configured to keep that user's services running (linger). If linger is not
available, use the foreground command under an approved process supervisor;
automatic startup across logout/reboot may require an administrator to
preconfigure service management.

Use the worker artifact from the same Pilot Beta release as the server images;
the Environment Work protocol must stay aligned between them.

## Upgrade and rollback

Download and extract the next release bundle into a separate release
directory. Back up `./data`, then copy the current `.env` into that directory
without overwriting its versioned image references. Pull and start the new
version:

```bash
docker compose -f docker-compose.deployment.yml pull
docker compose -f docker-compose.deployment.yml up -d
docker compose -f docker-compose.deployment.yml ps
curl --fail http://127.0.0.1:8787/health
```

To roll back, restore the previous bundle's image references in `.env` and run
the same `pull` and `up -d` commands. Database migrations may not be reversible;
restore the matching data backup as part of rollback when required.

## SQLite startup errors

If startup reports `SQLITE_CANTOPEN: unable to open database file`, check
the bind mount as the service user, even if the main container is restarting:

```bash
docker compose -f docker-compose.deployment.yml run --rm --no-deps \
  --entrypoint sh oma-server -c \
  'id; ls -ldn /app/data; ls -ln /app/data/oma.db /app/data/auth.db 2>/dev/null; test -w /app/data'
```

An unwritable directory or existing database owned by another user can
cause this error. Stop both services, back up the data, and run the data
ownership preparation command from First install, then start the services
again. This fixes the mounted directory without rebuilding the images.
If ownership is already correct, check for a read-only mount, exhausted
storage, or a host security policy denying access to the bind mount.

## Publishing

Create and push a version tag such as `oma-beta-v0.1.0-beta.1`. GitHub
Actions builds both images for `linux/amd64`, pushes them to GHCR, and attaches
the source-free deployment bundle, its checksum, and the standalone worker
package to the GitHub Release. Before the first run, add the repository Actions
secret `NVIDIA_PACKAGES_READ_TOKEN` with a GitHub classic token that can read
the private `@nvidia/openshell-sdk` package from GitHub Packages. The workflow
can also be run manually from the Actions tab with an explicit Pilot Beta
version tag.
