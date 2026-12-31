# Local Docker evaluation

The goal is a browser-based first run with Docker Compose v2, without a host
compiler, Python, or a shared administrator password. Keep the signed-off
source release and its installation instructions available independently.

## Acceptance plan

1. Identify the published source and inspect the old registry deployment.
2. Prepare versioned backend, web and database images without retagging old releases.
3. Supply a pull-only Compose file. Publish only a loopback web port.
4. Generate persistent, per-installation secrets and wait for database and API health.
5. Require explicit first-run consent. Let the owner choose an empty workspace
   or the official project delivery example. Never replay an interrupted import.
6. Test both paths with fresh volumes, check data after restart, and verify
   independent registry pulls before promoting either registry.
7. Keep the public English and Chinese instructions on the verified source path
   until the exact image digests and downloadable Compose file are public.

This is a local evaluation, not a production deployment or an upgrade tool.

## Maintainer verification

From a verified source tree matching the Core and web base images, apply the
trial packaging, quickstart and demo seed changes together. Set CORE and WEB
to those local image references. Run from the repository root.

```sh
python3 -B -m unittest discover -s scripts -p test_trial_install.py
bash distribution/trial/build.sh
cd distribution/trial
export AURA_REGISTRY=auraboot-local
docker compose up -d --pull never --wait
```

Open <http://localhost:3000> on the Docker host. Use a new Compose project
name and free AURABOOT_PORT for each independent test. Check both languages,
a blank workspace and a project delivery sample. The sample records are in
Chinese. Run `docker compose stop` and then repeat the same start command.
Confirm that the original administrator can sign in and records persist.

Keep the database, files, setup state and key volumes together. Never use
`down -v` to troubleshoot. If bootstrap stops after writing partial state,
check `docker compose logs` locally and keep the original volumes. Use a fresh
project name to try again. Do not point this bundle at existing databases.

## Offline package

Use a verified linux/amd64 build, the matching release license files and
a new output path. From the repository root:

```sh
docker image save auraboot-local/trial-db:1.0.0-1 auraboot-local/trial-core:1.0.0-1 auraboot-local/trial-web:1.0.0-1 > images.tar
gzip -1 images.tar
python3 distribution/trial/package-offline.py images.tar.gz trial.zip --release "$RELEASE_DIR"
```

The ZIP contains the image archive, license files, checksums, bilingual
instructions and an offline Compose file. It requires no hidden environment
file. Extract it and follow [the trial instructions](offline.md). Check the
image IDs before sharing the archive. The packager does not authenticate
the input images.

If the Docker host has exhausted its automatic address pools, ask the host
administrator for an unused subnet and add it in a project-local
compose.override.yaml under networks.default.ipam.config. Keep this host
override out of the package. Never prune unrelated networks.
