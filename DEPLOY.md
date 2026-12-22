---
type: product-doc
status: active
updated: 2026-12-20
---

# AuraBoot — Deployment Guide

## RC1 project demo from Guangzhou TCR

The [English](https://auraboot.com/docs/getting-started/installation) and [Chinese](https://auraboot.com/docs/zh-CN/getting-started/installation) guides provide the 32 KB setup archive with scripts and sample data. The installer pulls three images by digest from the public Guangzhou TCR registry. Use a fresh Linux AMD64 host with local Docker Engine, Compose v2 supporting `--wait`, Bash, Python 3.8+, curl, tar, flock and GNU coreutils. Reserve port 3000 and free address space in `10.254.0.0/16`. No registry account, source build or model key is required.

Run this in a new directory with access to auraboot.com and TCR. Stop if verification fails.

```bash
file=auraboot-rc1-linux-amd64-setup.tar.gz
curl -qfsS --max-filesize 32361 "https://auraboot.com/downloads/rc1/$file" -o "$file" &&
echo "587cf47ad8fce834fca6444b7787334c53f99a469a7d658f9df07d9896ba7b52  $file" | sha256sum -c - &&
  mkdir -m 700 auraboot-demo &&
  tar -xzf "$file" -C auraboot-demo &&
  cd auraboot-demo/kit &&
  bash install.sh install 3000 &&
  bash install.sh verify
```

Open http://127.0.0.1:3000 on the host. Find the generated admin email and password in the private `settings.env` file. Expect eight projects, 24 tasks and 32 milestones. Keep this directory private. Run `bash install.sh stop` and `bash install.sh start` here to resume without reinitializing. This is a local evaluation. Downloads require network access and the shared registry may throttle transfers.

The archive does not include Docker, image layers or a configured agent. The three images come from `ccr.ccs.tencentyun.com/aurabootteam`. If setup stops after creating `settings.env`, keep that file and review the failure before retrying. Never reuse a partially seeded database as a fresh trial.

## Quick Start (Docker)

The fastest way to run the full AuraBoot platform is with Docker Compose.
Only PostgreSQL is required — Redis and MinIO are optional.

### Databases

PostgreSQL 15+ is the supported database and ships preconfigured. The
platform's datasource is standard JDBC (`DATABASE_URL`), so other databases
are technically reachable, but **no additional JDBC drivers are bundled**:
`mysql-connector-j`, for example, is GPL-licensed and deliberately excluded
from the distribution. To run against MySQL you must provide the connector
jar on the backend classpath yourself (e.g. via your own image build or
`loader.path`).

The backend test runtime includes the MySQL connector for Testcontainers
readiness checks and JDBC integration tests. This test-only dependency is
managed by the Spring Boot BOM and does not add the driver to the production
runtime classpath or distribution.

```bash
# Clone the repository
git clone https://github.com/AuraBootTeam/auraboot.git
cd auraboot

# Configure the installation environment
test -f .env || cp .env.example .env
chmod 600 .env
# Prepare once; preserve existing installation keys across restarts.
python3 scripts/prepare-quickstart-env.py --file .env
# Edit .env with other settings (change JWT_SECRET for production).

# Start the full stack (first run builds images — allow 5-10 min)
docker compose --profile full up --build -d

# Bootstrap the stack (NOT optional — see below)
./scripts/quickstart.sh

# Open the app
open http://localhost:3000
# Default login: admin@auraboot.com / Test2026x
```

**`scripts/quickstart.sh` is not optional.** `docker compose up` starts the services and
nothing else: it creates no admin user and imports no plugins. Without this step the login
above fails with *"Invalid username or password"*, and even past it the platform has zero
models and zero menus. Run setup once on an empty instance. Restart existing services without reimporting plugins. (On Windows, run
it from WSL or Git Bash — see [Windows](#windows) below.)

### Windows

Windows is supported through the **Docker path** (not native-host deployment). Install
**Docker Desktop** — it runs the whole stack in its WSL2 backend — and use the same
`docker compose --profile full up --build -d` command as above.

Two things differ from macOS/Linux:

- **Run the shell scripts from a bash environment.** `scripts/quickstart.sh` (the
  mandatory bootstrap step that creates the admin user and imports the plugins), and any
  other `scripts/*.sh`, must be run from a **WSL** shell or **Git Bash**, not
  PowerShell/cmd. The bootstrap script needs `bash`, `curl` and `python3` and talks to the published port, so they
  work unchanged.
- **Open the app with `start` instead of `open`:** `start http://localhost:3000`.

Native, non-Docker deployment directly on a Windows host is **not** supported: the
reset/init/build tooling is bash-only and the repo ships no `gradlew.bat`. Use Docker
(above) or WSL for anything beyond running the compose stack.

## Pull-only deployment (no source checkout, no build)
For a new Linux AMD64 evaluation, use the three GHCR images and the matching
setup files from RC1. Use Bash, Python 3, curl and Docker Compose v2 with
`--wait` support. Start in an empty directory on a host without an existing
AuraBoot stack. Keep ports 3000 and 15432 free or select unused local ports.
Keep the same environment file for restarts.

```bash
set -eu
umask 077
base=https://raw.githubusercontent.com/AuraBootTeam/auraboot/8fea2fdf57757db9a6abaa49292fe64adcb9b9ab
mkdir -p scripts/application
for f in docker-compose.pull.yml scripts/quickstart.sh scripts/prepare-quickstart-env.py scripts/application/core-admin-session.py; do
  curl -qfsSL "$base/$f" -o "$f"
done
python3 - <<'PYTHON'
import secrets
with open('.env', 'x') as f:
    print('TAG=v1.1.0-rc.1', 'POSTGRES_PORT=15432', 'AURABOOT_PORT=3000', sep='\n', file=f)
    for name in ('JWT_SECRET', 'SESSION_SECRET', 'POSTGRES_PASSWORD', 'ADMIN_PASSWORD'):
        print(name, secrets.token_hex(32), sep='=', file=f)
PYTHON
python3 scripts/prepare-quickstart-env.py --file .env
# For the Guangzhou RC1 mirror, uncomment this line before running the block.
# echo 'REGISTRY=ccr.ccs.tencentyun.com/aurabootteam' >> .env
docker compose -f docker-compose.pull.yml pull
docker compose -f docker-compose.pull.yml up -d --wait
```

After startup, run the following once in the same directory. It imports the
project plugin and its dependencies. For the eight sample projects follow
the [project delivery guide](README.md#quick-start) instead on a fresh instance.

```bash
source .env
BACKEND_URL="http://localhost:$AURABOOT_PORT" ADMIN_PASSWORD="$ADMIN_PASSWORD" bash scripts/quickstart.sh --project-delivery
```

Sign in at the selected local port as `admin@auraboot.com` using the generated
`ADMIN_PASSWORD` in your private `.env` file. Do not share that file.

| Image | What it is |
|-------|-----------|
| `ghcr.io/aurabootteam/auraboot` | Backend (Spring Boot) + OSS config plugins baked in |
| `ghcr.io/aurabootteam/auraboot-frontend` | Frontend (BFF + SSR) |
| `ghcr.io/aurabootteam/auraboot-postgres` | PostgreSQL 16 (pgvector) + schema seeded on first boot |

**Mainland China:** Before the first Compose pull, select the public Guangzhou
TCR mirror by adding this line to the new `.env` generated above.

```dotenv
REGISTRY=ccr.ccs.tencentyun.com/aurabootteam
```

Keep `TAG=v1.1.0-rc.1`. Both this tag and `1.1.0-rc.1` match the GHCR
Linux AMD64 manifests for all three images. No registry login is required.
There is no TCR `latest` tag or ARM64 build for this batch. The shared
registry may throttle transfers. The curl loop above uses GitHub. For the
same four files from [Gitee](https://gitee.com/auraboot/auraboot), replace
the download loop with this block in a new directory. Continue with the
Python environment setup above. Keep the Gitee checkout separate from the
Compose working directory.

```bash
set -eu
umask 077
git clone --depth 1 --branch v1.1.0-rc.1 https://gitee.com/auraboot/auraboot.git rc1-source
test "$(git -C rc1-source rev-parse HEAD)" = "8fea2fdf57757db9a6abaa49292fe64adcb9b9ab"
mkdir -p scripts/application
for f in docker-compose.pull.yml scripts/quickstart.sh scripts/prepare-quickstart-env.py scripts/application/core-admin-session.py; do
  cp "rc1-source/$f" "$f"
done
```

This clones the RC1 source tree without compiling it. The mirror covers Git
refs. Use GitHub for release assets or the website for the demo archive.

Redis / MinIO / monitoring are advanced add-ons — for those, use the source
`docker-compose.yml` profiles (`--profile cache` / `storage` / `monitoring`). Redis is
not required for single-instance deployments.

## Core-only artifact deployment session

For a Core-only artifact bundle, initialize its database before running the bundled
`bin/auraboot-core-env.sh publish` or `verify` command. Set `ADMIN_EMAIL` and
`ADMIN_PASSWORD` to the administrator created in that database.

These commands log in and select the administrator's business space through the
production APIs. The platform operator space is excluded. When the administrator
belongs to multiple business spaces, export `AURA_ADMIN_TENANT_ID` with the exact
business tenant ID to select; an ambiguous or inaccessible selection fails before
configuration import. Credentials and session tokens are not written to the command's
output.

## Infrastructure Only (Local Development)

For local development, start only PostgreSQL and run services locally:

```bash
# Start PostgreSQL only
docker compose up -d

# Run backend (port 6443)
cd platform && ./gradlew bootRun

# Run frontend (port 5173)
cd web-admin && pnpm dev:full
```

## Profiles

| Profile | Command | What It Starts |
|---------|---------|----------------|
| Default | `docker compose up -d` | PostgreSQL |
| Full | `--profile full` | + Backend (6443), Frontend (3000) |
| Cache | `--profile cache` | + Redis (6379) — for multi-instance deployments |
| Storage | `--profile storage` | + MinIO (9000/9001) — for S3 file storage |
| Monitoring | `--profile monitoring` | + Prometheus (9090), Grafana (3001) |

Combine profiles as needed:

```bash
# Minimal (PostgreSQL + app)
docker compose --profile full up --build -d

# With Redis (multi-instance / distributed lock / real-time sync)
docker compose --profile full --profile cache up --build -d

# With MinIO (S3 file storage)
docker compose --profile full --profile storage up --build -d

# Everything
docker compose --profile full --profile cache --profile storage --profile monitoring up --build -d
```

### When to enable Redis

Redis is **not required** for single-instance deployments. Without Redis:
- Distributed locks use JVM-local locking
- Data sync SSE events are pushed in-process
- Event bus uses in-memory transport
- Message queue uses in-memory provider

Enable Redis (`--profile cache`) when:
- Running multiple backend instances behind a load balancer
- You need cross-instance real-time data sync
- You need distributed locking

To connect the backend to Redis, set `REDIS_HOST` in `.env`:
```bash
REDIS_HOST=redis
```

### When to enable MinIO

File storage defaults to local filesystem (`./data/files`). Enable MinIO (`--profile storage`) when:
- You need S3-compatible object storage
- Files need to survive container restarts without volume mounts
- You want a web UI for file management

## Environment Variables

Copy `.env.example` to `.env` and configure:

| Variable | Default | Required | Description |
|----------|---------|----------|-------------|
| `AURABOOT_PORT` | `3000` | No | Frontend exposed port |
| `POSTGRES_DB` | `aura_boot` | No | Database name |
| `POSTGRES_USER` | `auraboot` | No | Database user |
| `POSTGRES_PASSWORD` | `auraboot_dev` | **Yes (prod)** | Database password |
| `JWT_SECRET` | (weak default) | **Yes (prod)** | JWT signing secret (min 32 chars) |
| `OPEN_PLATFORM_PROTOCOL_SIGNING_KEY` | — | **Yes (community/prod)** | Persistent Open Platform protocol signing secret; share across replicas and restarts |
| `REDIS_HOST` | (empty) | No | Set to `redis` to enable Redis |
| `ANTHROPIC_API_KEY` | — | No | Enable AI/AuraBot features |
| `OPENAI_API_KEY` | — | No | OpenAI provider (alternative LLM) |
| `MINIO_ROOT_USER` | `minioadmin` | No | MinIO admin username |
| `MINIO_ROOT_PASSWORD` | `minioadmin` | **Yes (prod)** | MinIO admin password |
| `GF_ADMIN_USER` | `admin` | No | Grafana admin username |
| `GF_ADMIN_PASSWORD` | `admin` | **Yes (prod)** | Grafana admin password |
| `AURABOOT_BOOTSTRAP_ENABLED` | `true` | No | Auto-create default tenant on startup |

Generate a strong JWT secret:
```bash
openssl rand -hex 32
```

## Optional HTML report export

The default backend can export Markdown without a browser. If HTML export
returns HTTP 409 with `REPORT_RENDERER_NOT_CONFIGURED`, enable the renderer
on the backend host or in the backend image. A browser on the operator's
laptop does not enable server-side rendering.

1. From the matching checkout with workspace dependencies installed, run
   `cd web-admin && pnpm run build:report-renderer`. Copy the resulting
   `build/report-renderer` directory to `/opt/report` in the backend runtime.
2. In that directory, install the locked Node dependencies with
   `npm ci --ignore-scripts`. Provide Chromium and the required fonts.
   On a supported Linux host, run `npx playwright install chromium` as the
   service user with browser system libraries installed. Verify that user
   can execute `/opt/report/render-report` and launch the browser.
3. Set `AURABOOT_REPORT_EXPORT_RENDERER_ENABLED=true` and
   `AURABOOT_REPORT_EXPORT_RENDERER_COMMAND_0=/opt/report/render-report`
   for the backend. Restart that backend and export a saved report with
   real rows. Check HTML, PDF and Markdown against the preview.

HTTP 502 indicates a failed render. Check backend logs and the service
user's executable and browser access before retrying.

## Health Check URLs

Once the stack is running, verify all services are healthy:

| Service | URL | Expected |
|---------|-----|---------|
| Frontend | http://localhost:3000 | Login page |
| Backend health | `docker compose exec backend wget -qO- http://localhost:6443/actuator/health` | `{"status":"UP"}` |
| Backend API | http://localhost:3000/api/meta/models (via the frontend BFF) | JSON response |
| MinIO console | http://localhost:9001 | MinIO web UI (if enabled) |
| Prometheus | http://localhost:9090 | Prometheus UI (if enabled) |
| Grafana | http://localhost:3001 | Grafana dashboards (if enabled) |

Quick health check via curl:
```bash
docker compose exec backend wget -qO- http://localhost:6443/actuator/health | jq .status
# Expected: "UP"
```

## Common Operations

```bash
# View logs (all services)
docker compose --profile full logs -f

# View logs (specific service)
docker compose logs -f backend
docker compose logs -f frontend

# Restart a service
docker compose restart backend

# Stop everything
docker compose --profile full down

# Reset all data (WARNING: deletes all volumes)
docker compose --profile full down -v
docker compose --profile full up --build -d

# Rebuild images after code changes
docker compose --profile full up --build -d backend
docker compose --profile full up --build -d frontend
```

## Remote deploy to a host (pre-built images)

To deploy to a host that **can't build or pull the images** (air-gapped, GHCR-blocked,
or CN networks), use the self-contained orchestrator
[`scripts/deploy/oss-remote/deploy.sh`](scripts/deploy/oss-remote/deploy.sh). It builds the
backend + frontend images off-host, ships them with `docker save | ssh docker load`,
brings the stack up, bootstraps the admin + plugins, seeds showcase demo data, and
verifies the live URL — nothing is compiled on the target host.

```bash
HOST=root@1.2.3.4 PUBLIC_URL=http://1.2.3.4 scripts/deploy/oss-remote/deploy.sh
```

Supports a `coexist` mode to slot in behind an existing reverse proxy on the host
without touching its config. See [`scripts/deploy/oss-remote/README.md`](scripts/deploy/oss-remote/README.md).

## Production Checklist

Before going to production:

- [ ] Change `JWT_SECRET` to a cryptographically random value (`openssl rand -hex 32`)
- [ ] Change `POSTGRES_PASSWORD` to a strong password
- [ ] Set `REDIS_HOST=redis` and enable `--profile cache` for multi-instance
- [ ] Change `MINIO_ROOT_PASSWORD` if using MinIO
- [ ] Set `ANTHROPIC_API_KEY` if you want AI features
- [ ] Put a reverse proxy (nginx / Cloudflare) in front for TLS termination
- [ ] Configure SMTP settings for email notifications
- [ ] Set `GF_ADMIN_PASSWORD` if using Grafana monitoring
- [ ] Review `AURABOOT_BOOTSTRAP_ENABLED` — disable after initial setup if desired

## Reverse Proxy (nginx)

For production TLS termination, put nginx in front of the frontend container.
Example nginx config snippet:

```nginx
server {
    listen 443 ssl;
    server_name app.example.com;

    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    location / {
        proxy_pass http://localhost:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

## Troubleshooting

### Backend doesn't start

Check if PostgreSQL is healthy:
```bash
docker compose ps postgres
docker compose logs postgres
```

Wait for the backend health check — initial startup can take up to 2 minutes:
```bash
docker compose logs -f backend | grep -E "Started|ERROR|Exception"
```

### Frontend shows blank page / API errors

Check the BFF can reach the backend:
```bash
docker compose logs frontend
# Look for "SPRING_BOOT_URL" configuration and connection errors
```

Verify the backend is running (6443 is not published to the host; run the
check inside the backend container):
```bash
docker compose exec backend wget -qO- http://localhost:6443/actuator/health
```

### Database connection refused

The backend connects to postgres via Docker network (`postgres:5432`).
If running backend locally against Docker postgres, use `localhost:5432`.

### Port conflicts

If ports 3000, 6443, or 5432 are in use, change `AURABOOT_PORT` in `.env`
or stop the conflicting processes.

### Rebuilding after code changes

```bash
# Rebuild and restart just the backend
docker compose --profile full up --build -d backend

# Rebuild and restart just the frontend
docker compose --profile full up --build -d frontend
```

### Reset and start fresh

```bash
docker compose --profile full down -v  # removes all data volumes
docker compose --profile full up --build -d
```
