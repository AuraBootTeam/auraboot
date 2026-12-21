#!/usr/bin/env bash
set -Eeuo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)/ci/isolated-release-network.sh"

fatal() { printf 'product-release-image-gate: %s\n' "$*" >&2; exit 2; }
fail() { printf 'product-release-image-gate: %s\n' "$*" >&2; exit 1; }
info() { printf '==> %s\n' "$*"; }
need() { command -v "$1" >/dev/null 2>&1 || fatal "missing dependency: $1"; }

create_isolated_network() {
  create_isolated_release_network "$NETWORK" "$ARTIFACTS/network-allocation.tsv" \
    || fatal 'isolated release network unavailable'
}

# Verification-only key: generated per attempt, kept outside the artifact archive.
create_verification_crypto_env() {
  local file="$1" key
  [[ "$file" == /* && ! -e "$file" && ! -L "$file" ]] || return 2
  key="$(openssl rand -base64 32)" || return 2
  [[ "$key" =~ ^[A-Za-z0-9+/]{43}=$ ]] || return 2
  (umask 077; set -o noclobber; printf 'FIELD_ENCRYPTION_KEY=%s\n' "$key" > "$file")
}

wait_for_final_postgres() {
  local container="$1" database="$2" label="$3" attempt
  # The official image briefly exposes its temporary init server before
  # shutting it down and starting the final server. `pg_isready` alone can hit
  # that transient window, so require both the init-complete marker and a live
  # connection from the final server.
  for attempt in $(seq 1 120); do
    if docker logs "$container" 2>&1 \
        | grep -q 'PostgreSQL init process complete; ready for start up.' \
      && docker exec "$container" pg_isready -U auraboot -d "$database" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  fatal "$label PostgreSQL never reached its final ready state"
}

: "${AURA_CI_JOB_ID:?run through the local CI control plane}"
: "${AURA_REGRESSION_ARTIFACTS:?AURA_REGRESSION_ARTIFACTS is required}"
: "${AURA_CI_BUILDER_ID:?AURA_CI_BUILDER_ID is required}"
: "${AURA_CORE_PROJECT_ROOT:?AURA_CORE_PROJECT_ROOT is required}"
: "${AURA_PRODUCT_PROJECT_ROOT:?AURA_PRODUCT_PROJECT_ROOT is required}"
: "${AURA_PRODUCT_ID:?AURA_PRODUCT_ID is required}"
: "${AURA_PRODUCT_MIGRATION_OWNER:?AURA_PRODUCT_MIGRATION_OWNER is required}"
: "${AURA_PRODUCT_IMAGE_LAYOUT:?AURA_PRODUCT_IMAGE_LAYOUT is required}"
: "${AURA_PRODUCT_LIFECYCLE:?AURA_PRODUCT_LIFECYCLE is required}"
: "${AURA_RELEASE_SCREENSHOT_IDS:?AURA_RELEASE_SCREENSHOT_IDS is required}"
EXPECT_RELEASE_REGISTRATION="${AURA_PRODUCT_EXPECTS_RELEASE_REGISTRATION:-0}"
KEEP_RUNTIME="${AURA_RELEASE_KEEP_RUNTIME:-1}"
case "$KEEP_RUNTIME" in
  0|1) ;;
  *) fatal 'AURA_RELEASE_KEEP_RUNTIME must be 0 or 1' ;;
esac
case "$EXPECT_RELEASE_REGISTRATION" in
  0|1) ;;
  *) fatal 'AURA_PRODUCT_EXPECTS_RELEASE_REGISTRATION must be 0 or 1' ;;
esac
PRODUCT_PNPM_ENV=()
if [[ -n "${AURA_PRODUCT_PNPM_AUTO_INSTALL_PEERS:-}" ]]; then
  case "$AURA_PRODUCT_PNPM_AUTO_INSTALL_PEERS" in
    true|false) PRODUCT_PNPM_ENV=("NPM_CONFIG_AUTO_INSTALL_PEERS=$AURA_PRODUCT_PNPM_AUTO_INSTALL_PEERS") ;;
    *) fatal 'AURA_PRODUCT_PNPM_AUTO_INSTALL_PEERS must be true or false' ;;
  esac
fi
PUBLISH_REGISTRY="${AURA_RELEASE_PUBLISH_REGISTRY:-0}"
case "$PUBLISH_REGISTRY" in
  0|1) ;;
  *) fatal 'AURA_RELEASE_PUBLISH_REGISTRY must be 0 or 1' ;;
esac
PLAYWRIGHT_IMAGE="${AURA_CI_PLAYWRIGHT_IMAGE:-mcr.microsoft.com/playwright@sha256:9bd26ad900bb5e0f4dee75839e957a89ae89c2b7ab1e76050e559790e946b948}"
[[ "$PLAYWRIGHT_IMAGE" =~ ^mcr.microsoft.com/playwright@sha256:[0-9a-f]{64}$ ]] || fatal 'Playwright image must be pinned to an official digest'
if [[ "$PUBLISH_REGISTRY" == 1 ]]; then
  : "${AURA_RELEASE_REGISTRY:?AURA_RELEASE_REGISTRY is required when remote publication is enabled}"
  : "${AURA_RELEASE_REGISTRY_USERNAME:?AURA_RELEASE_REGISTRY_USERNAME is required when remote publication is enabled}"
  : "${AURA_RELEASE_REGISTRY_PASSWORD_FILE:?AURA_RELEASE_REGISTRY_PASSWORD_FILE is required when remote publication is enabled}"
  [[ -f "$AURA_RELEASE_REGISTRY_PASSWORD_FILE" && ! -L "$AURA_RELEASE_REGISTRY_PASSWORD_FILE" \
    && -r "$AURA_RELEASE_REGISTRY_PASSWORD_FILE" ]] \
    || fatal 'release registry password file must be a readable regular non-symlink file'
fi

for command_name in cmp curl diff docker git node openssl pnpm python3 sha256sum tar; do need "$command_name"; done
[[ "$(uname -s)" == Linux ]] || fatal 'release images must be built on the admitted Linux CI host'
[[ "$(uname -m)" == x86_64 ]] || fatal 'release image builder must be x86_64'
[[ "${AURA_OCI_BUILDER:-docker}" == docker ]] || fatal 'AURA_OCI_BUILDER must be docker; local container fallbacks are prohibited'
MUTATION="${AURA_RELEASE_MUTATION:-}"
case "${AURA_RELEASE_EXPORT_PACKAGE:-0}" in
  0|1) ;;
  *) fatal 'AURA_RELEASE_EXPORT_PACKAGE must be 0 or 1' ;;
esac
case "${AURA_RELEASE_EXPORT_PLATFORM_PACKAGE:-0}" in
  0|1) ;;
  *) fatal 'AURA_RELEASE_EXPORT_PLATFORM_PACKAGE must be 0 or 1' ;;
esac
PLATFORM_ARCHIVE="${AURA_PRODUCT_PLATFORM_ARCHIVE:-}"
if [[ -n "$PLATFORM_ARCHIVE" ]]; then
  [[ "$PLATFORM_ARCHIVE" == /* ]] || fatal 'absolute frozen platform archive required'
  : "${AURA_CI_DATASET_INPUTS:?original dataset receipt required for platform reuse}"
fi
WEB_PLATFORM_ARCHIVE="${AURA_PRODUCT_WEB_PLATFORM_ARCHIVE:-}"
WEB_PLATFORM_SELECTION="${AURA_PRODUCT_WEB_PLATFORM_SELECTION:-}"
CORE_WEB_ARGS=()
[[ -z "${AURA_PRODUCT_WEB_PLATFORM_SOURCE:-}" ]] || fatal 'Managed Web reuse requires a frozen selection record, not an ambient source override'
if [[ -n "$WEB_PLATFORM_ARCHIVE" || -n "$WEB_PLATFORM_SELECTION" ]]; then
  [[ -z "$PLATFORM_ARCHIVE" && "$WEB_PLATFORM_ARCHIVE" == /* && "$WEB_PLATFORM_SELECTION" == /* ]] \
    || fatal 'Web reuse requires absolute archive/selection inputs; full-platform selection is mutually exclusive'
  : "${AURA_CI_DATASET_INPUTS:?original dataset receipt required for Web reuse}"
  CORE_WEB_ARGS=(--web-platform-archive "$WEB_PLATFORM_ARCHIVE" --web-platform-selection "$WEB_PLATFORM_SELECTION")
fi
case "$MUTATION" in
  ''|locked-plugin-byte) ;;
  *) fatal "unsupported release mutation: $MUTATION" ;;
esac

CORE_ROOT="$(cd "$AURA_CORE_PROJECT_ROOT" && pwd)"
PRODUCT_ROOT="$(cd "$AURA_PRODUCT_PROJECT_ROOT" && pwd)"
LIFECYCLE_SOURCE="$PRODUCT_ROOT/$AURA_PRODUCT_LIFECYCLE"
for repo in "$CORE_ROOT" "$PRODUCT_ROOT"; do
  [[ -z "$(git -C "$repo" status --porcelain --untracked-files=all)" ]] || fatal "CI checkout is dirty: $repo"
done
CORE_SHA="$(git -C "$CORE_ROOT" rev-parse HEAD)"
PRODUCT_SHA="$(git -C "$PRODUCT_ROOT" rev-parse HEAD)"
[[ "$CORE_SHA" =~ ^[0-9a-f]{40}$ && "$PRODUCT_SHA" =~ ^[0-9a-f]{40}$ ]] || fatal 'checkout HEAD is not immutable'

CORPUS_CONFIG="${AURA_PRODUCT_CORPUS_CONFIG:-}"
CORPUS_VERIFIER="${AURA_PRODUCT_CORPUS_VERIFIER:-}"
CORPUS_CONTAINER_ARGS=()
if [[ -n "$CORPUS_CONFIG" || -n "$CORPUS_VERIFIER" ]]; then
  for corpus_input in "$CORPUS_CONFIG" "$CORPUS_VERIFIER"; do
    [[ -n "$corpus_input" && "$corpus_input" != /* && "$corpus_input" =~ ^[A-Za-z0-9._/-]+$ ]] \
      || fatal 'corpus inputs must be repository-relative tracked files'
    [[ "/$corpus_input/" != *'/../'* && "/$corpus_input/" != *'/./'* ]] \
      || fatal 'corpus input contains an unsafe path component'
    [[ "$(git -C "$PRODUCT_ROOT" cat-file -t "$PRODUCT_SHA:$corpus_input" 2>/dev/null || true)" == blob ]] \
      || fatal 'corpus inputs must be tracked at the exact product commit'
  done
  # The browser driver owns the HTTP fixture on the CI host. Its loopback is
  # different from the release container's loopback; expose one explicit host
  # alias rather than letting a serviceTask call the wrong listener.
  CORPUS_CONTAINER_ARGS=(--add-host aura-ci-fixture-host:host-gateway
    -e AURA_SSRF_ALLOWED_PRIVATE_HOSTS=aura-ci-fixture-host)
fi
SIGNATURE_ENV=()
case "${AURA_PRODUCT_SIGNATURE_KEY_REQUIRED:-0}" in
  0) ;;
  1) SIGNATURE_ENV=(-e "BPM_SIGNATURE_SECRET_KEY=$(openssl rand -hex 32)") ;;
  *) fatal 'AURA_PRODUCT_SIGNATURE_KEY_REQUIRED must be 0 or 1' ;;
esac

RUNTIME_ARGS=()
RUNTIME_ARGS_REL="${AURA_PRODUCT_RUNTIME_ARGS_FILE:-}"
if [[ -n "$RUNTIME_ARGS_REL" ]]; then
  [[ "$RUNTIME_ARGS_REL" != /* && "$RUNTIME_ARGS_REL" =~ ^[A-Za-z0-9._/-]+$ ]] \
    || fatal 'product runtime args file must be repository-relative'
  [[ "/$RUNTIME_ARGS_REL/" != *'/../'* && "/$RUNTIME_ARGS_REL/" != *'/./'* ]] \
    || fatal 'product runtime args file contains an unsafe path component'
  [[ "$(git -C "$PRODUCT_ROOT" cat-file -t "$PRODUCT_SHA:$RUNTIME_ARGS_REL" 2>/dev/null || true)" == blob ]] \
    || fatal 'product runtime args file must be tracked at the exact product commit'
  while IFS= read -r runtime_arg || [[ -n "$runtime_arg" ]]; do
    [[ -n "$runtime_arg" && "$runtime_arg" != \#* ]] || continue
    [[ "$runtime_arg" =~ ^--[a-z0-9.-]+=[A-Za-z0-9._/:=,-]+$ ]] \
      || fatal "invalid product runtime argument: $runtime_arg"
    RUNTIME_ARGS+=("$runtime_arg")
  done <"$PRODUCT_ROOT/$RUNTIME_ARGS_REL"
fi

FIXTURE_REL="${AURA_PRODUCT_RELEASE_FIXTURE:-}"
FIXTURE_CONTAINER_ROOT=''
FIXTURE_DIGEST=''
if [[ -n "$FIXTURE_REL" ]]; then
  [[ "$FIXTURE_REL" != /* ]] || fatal 'release acceptance fixture must be product-repository relative'
  [[ "$FIXTURE_REL" != */ ]] || fatal 'release acceptance fixture must not have a trailing slash'
  [[ "$FIXTURE_REL" =~ ^[A-Za-z0-9._/-]+$ ]] \
    || fatal 'release acceptance fixture contains unsupported path characters'
  IFS='/' read -r -a fixture_parts <<<"$FIXTURE_REL"
  for fixture_part in "${fixture_parts[@]}"; do
    [[ -n "$fixture_part" && "$fixture_part" != . && "$fixture_part" != .. ]] \
      || fatal 'release acceptance fixture contains an unsafe path component'
  done
  [[ "$(git -C "$PRODUCT_ROOT" cat-file -t "$PRODUCT_SHA:$FIXTURE_REL" 2>/dev/null || true)" == tree ]] \
    || fatal 'release acceptance fixture must be a tracked directory at the exact product commit'
  FIXTURE_DIGEST="sha256:$(git -C "$PRODUCT_ROOT" archive "$PRODUCT_SHA" "$FIXTURE_REL" | sha256sum | awk '{print $1}')"
  FIXTURE_CONTAINER_ROOT="/tmp/aura-release-fixtures/$FIXTURE_REL"
fi

ACCEPTANCE_MIGRATIONS_REL="${AURA_PRODUCT_ACCEPTANCE_MIGRATIONS_DIR:-}"
ACCEPTANCE_MIGRATION_ARGS=()
FLYWAY_RUNTIME_LOCATIONS=filesystem:/flyway/core,filesystem:/flyway/product
if [[ -n "$ACCEPTANCE_MIGRATIONS_REL" ]]; then
  [[ -n "$FIXTURE_REL" && "$ACCEPTANCE_MIGRATIONS_REL" == "$FIXTURE_REL/migrations" ]] \
    || fatal 'acceptance migrations must belong to the declared tracked fixture'
  [[ "$(git -C "$PRODUCT_ROOT" cat-file -t "$PRODUCT_SHA:$ACCEPTANCE_MIGRATIONS_REL" 2>/dev/null || true)" == tree ]] \
    || fatal 'acceptance migration directory must be tracked at the exact product commit'
  ACCEPTANCE_MIGRATION_ARGS=(-v "$PRODUCT_ROOT/$ACCEPTANCE_MIGRATIONS_REL:/flyway/acceptance:ro")
  FLYWAY_RUNTIME_LOCATIONS+=,filesystem:/flyway/acceptance
fi
CORPUS_PREFLIGHT_SPEC="${AURA_PRODUCT_CORPUS_PREFLIGHT_SPEC:-}"
CORPUS_PREFLIGHT_SETUP_SPEC="${AURA_PRODUCT_CORPUS_PREFLIGHT_SETUP_SPEC:-}"
CORPUS_PREFLIGHT_COUNT="${AURA_PRODUCT_CORPUS_PREFLIGHT_COUNT:-}"
if [[ -n "$CORPUS_PREFLIGHT_SPEC" ]]; then
  [[ "$CORPUS_PREFLIGHT_COUNT" =~ ^[1-9][0-9]*$ ]] || fatal 'positive corpus preflight count required'
  [[ -n "$CORPUS_CONFIG" && "$CORPUS_PREFLIGHT_SPEC" != /* && "$CORPUS_PREFLIGHT_SPEC" =~ ^[A-Za-z0-9._/-]+$ \
    && "/$CORPUS_PREFLIGHT_SPEC/" != *'/../'* && "/$CORPUS_PREFLIGHT_SPEC/" != *'/./'* ]] \
    || fatal 'corpus preflight requires one safe tracked spec'
  [[ "$(git -C "$PRODUCT_ROOT" cat-file -t "$PRODUCT_SHA:$CORPUS_PREFLIGHT_SPEC" 2>/dev/null || true)" == blob ]] \
    || fatal 'corpus preflight spec must be tracked at the exact product commit'
fi
CORPUS_PREFLIGHT_ARGS=()
if [[ -n "$CORPUS_PREFLIGHT_SETUP_SPEC" ]]; then
  [[ -n "$CORPUS_PREFLIGHT_SPEC" && "$CORPUS_PREFLIGHT_SETUP_SPEC" != /* \
    && "$CORPUS_PREFLIGHT_SETUP_SPEC" =~ ^[A-Za-z0-9._/-]+$ \
    && "/$CORPUS_PREFLIGHT_SETUP_SPEC/" != *'/../'* && "/$CORPUS_PREFLIGHT_SETUP_SPEC/" != *'/./'* \
    && "$(git -C "$PRODUCT_ROOT" cat-file -t "$PRODUCT_SHA:$CORPUS_PREFLIGHT_SETUP_SPEC" 2>/dev/null || true)" == blob ]] \
    || fatal 'corpus preflight setup must be one safe exact-commit tracked spec'
  CORPUS_PREFLIGHT_ARGS+=("$CORPUS_PREFLIGHT_SETUP_SPEC")
fi
CORPUS_PREFLIGHT_ARGS+=("$CORPUS_PREFLIGHT_SPEC")

ARTIFACTS="$(cd "$AURA_REGRESSION_ARTIFACTS" && pwd)"
mkdir -p "$ARTIFACTS/logs" "$ARTIFACTS/e2e"
WORK_PARENT="${AURA_CI_RELEASE_WORK_ROOT:-/opt/aura-ci/state/release-image-work}"
mkdir -p "$WORK_PARENT"
WORK_ROOT="$WORK_PARENT/${AURA_CI_JOB_ID}-${AURA_PRODUCT_ID}"
[[ ! -e "$WORK_ROOT" && ! -L "$WORK_ROOT" ]] || fatal 'existing product work root must be inspected; explicit recovery required'
mkdir "$WORK_ROOT"
CORE_RELEASE="$WORK_ROOT/core-release"
PRODUCT_RELEASE="$WORK_ROOT/product-release"
STATE_ROOT="$WORK_ROOT/runtime"
PROJECT="${AURA_PRODUCT_ID}-${AURA_CI_JOB_ID//[^A-Za-z0-9_-]/-}"
NETWORK="$PROJECT-net"
PG_CONTAINER="$PROJECT-pg"
BUILD_PG_CONTAINER="$PROJECT-build-pg"
APP_CONTAINER="$PROJECT-app"
PUBLISH_CONTAINER="$PROJECT-publisher"
PLAYWRIGHT_CONTAINER="$PROJECT-playwright"
PAYLOAD_CONTAINER="$PROJECT-payload"
IMAGE_REF=''
IMAGE_ID=''
REGISTRY_IMAGE=''
REGISTRY_DIGEST_REF=''
DOCKER_CONFIG_ROOT="$WORK_ROOT/docker-config"
PG_IMAGE="${AURA_CI_PGVECTOR_IMAGE:-pgvector/pgvector:pg17}"
FLYWAY_IMAGE="${AURA_CI_FLYWAY_IMAGE:-flyway/flyway:12.8.1}"

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  # Preserve the final application log even when the runtime became healthy and
  # failed later during browser acceptance. The earlier runtime snapshot is
  # intentionally retained as startup evidence; this file captures shutdown-time
  # diagnostics before the ephemeral container is removed.
  if docker inspect "$APP_CONTAINER" >/dev/null 2>&1; then
    docker logs "$APP_CONTAINER" >"$ARTIFACTS/logs/application-final.log" 2>&1 || true
  fi
  if docker inspect "$PUBLISH_CONTAINER" >/dev/null 2>&1; then
    docker logs "$PUBLISH_CONTAINER" >"$ARTIFACTS/logs/publication-final.log" 2>&1 || true
  fi
  if docker inspect "$PLAYWRIGHT_CONTAINER" >/dev/null 2>&1; then
    docker logs "$PLAYWRIGHT_CONTAINER" >"$ARTIFACTS/logs/playwright-server.log" 2>&1 || true
  fi
  if [[ "$KEEP_RUNTIME" == 1 ]]; then
    # Verification environments remain available for owner review after either verdict.
    {
      printf 'job=%s\nexit_code=%s\nnetwork=%s\nwork_root=%s\n' "$AURA_CI_JOB_ID" "$status" "$NETWORK" "$WORK_ROOT"
      printf 'app_container=%s\npostgres_container=%s\n' "$APP_CONTAINER" "$PG_CONTAINER"
      [[ -z "${WEB_PORT:-}" ]] || printf 'web_url=http://127.0.0.1:%s\n' "$WEB_PORT"
      [[ -z "${APP_PORT:-}" ]] || printf 'backend_url=http://127.0.0.1:%s\n' "$APP_PORT"
    } >"$ARTIFACTS/runtime-retained.txt"
    info "retained verification environment: $ARTIFACTS/runtime-retained.txt"
    exit "$status"
  fi
  if [[ -x "$PRODUCT_RELEASE/$AURA_PRODUCT_LIFECYCLE" ]]; then
    if ! (umask 077; AURA_APP_ARTIFACT_ROOT="$PRODUCT_RELEASE" AURA_STATE_ROOT="$STATE_ROOT" \
      "$PRODUCT_RELEASE/$AURA_PRODUCT_LIFECYCLE" stop >"$ARTIFACTS/logs/product-stop.log" 2>&1); then
      printf 'job=%s\nexit_code=%s\nwork_root=%s\ncleanup=product-stop-failed\n' \
        "$AURA_CI_JOB_ID" "$status" "$WORK_ROOT" >"$ARTIFACTS/runtime-retained.txt"
      [[ "$status" != 0 ]] || status=2
      exit "$status"
    fi
  fi
  docker rm -f "$PLAYWRIGHT_CONTAINER" "$APP_CONTAINER" "$PUBLISH_CONTAINER" "$PAYLOAD_CONTAINER" "$PG_CONTAINER" "$BUILD_PG_CONTAINER" >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
  [[ -z "$REGISTRY_IMAGE" ]] || docker image rm "$REGISTRY_IMAGE" >/dev/null 2>&1 || true
  [[ -z "$REGISTRY_DIGEST_REF" ]] || docker image rm "$REGISTRY_DIGEST_REF" >/dev/null 2>&1 || true
  [[ -z "$IMAGE_REF" ]] || docker image rm "$IMAGE_REF" >/dev/null 2>&1 || true
  [[ -z "$IMAGE_ID" ]] || docker image rm "$IMAGE_ID" >/dev/null 2>&1 || true
  [[ ! -d "$DOCKER_CONFIG_ROOT" ]] || find "$DOCKER_CONFIG_ROOT" -depth -delete
  # Diagnostics already live in ARTIFACTS (copied above); the work root is ephemeral
  # on every verdict — retaining it on failure is what filled the disk with corpses.
  [[ ! -d "$WORK_ROOT" ]] || find "$WORK_ROOT" -depth -delete
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

CI=1 pnpm --dir "$CORE_ROOT" install --frozen-lockfile --ignore-scripts \
  >"$ARTIFACTS/logs/core-pnpm-install.log" 2>&1 \
  || fatal 'AuraBoot artifact build dependencies unavailable'
if [[ -n "$PLATFORM_ARCHIVE" ]]; then
  info "consuming selected AuraBoot artifacts core=$CORE_SHA (no Core compilation)"
  node "$CORE_ROOT/scripts/application/platform-artifact-package.mjs" consume \
    "$PLATFORM_ARCHIVE" "$AURA_CI_DATASET_INPUTS" "$CORE_RELEASE" "$CORE_SHA" \
    >"$ARTIFACTS/platform-consumption-receipt.json" 2>"$ARTIFACTS/logs/core-artifacts.log" \
    || fail 'selected AuraBoot artifacts rejected; no source-build fallback'
else
  info "building AuraBoot artifacts core=$CORE_SHA"
  NPM_CONFIG_REGISTRY=https://registry.npmjs.org AURA_OCI_BUILDER=docker \
  node "$CORE_ROOT/scripts/application/stage-core-only-artifacts.mjs" \
  --repo-root "$CORE_ROOT" --output "$CORE_RELEASE" "${CORE_WEB_ARGS[@]}" >"$ARTIFACTS/logs/core-artifacts.log" 2>&1 \
  || fail 'AuraBoot artifact build failed; see logs/core-artifacts.log'
fi

info "building $AURA_PRODUCT_ID artifacts product=$PRODUCT_SHA"
env CI=1 "${PRODUCT_PNPM_ENV[@]}" pnpm --dir "$PRODUCT_ROOT" install --frozen-lockfile --ignore-scripts \
  >"$ARTIFACTS/logs/product-pnpm-install.log" 2>&1 \
  || fatal 'product artifact build dependencies unavailable'
create_isolated_network
docker run -d --name "$BUILD_PG_CONTAINER" --network "$NETWORK" -p 127.0.0.1::5432 \
  -e POSTGRES_USER=auraboot -e POSTGRES_PASSWORD=auraboot_ci -e POSTGRES_DB=aura_product_build_ci \
  "$PG_IMAGE" >/dev/null || fatal 'product build PostgreSQL container failed to start'
wait_for_final_postgres "$BUILD_PG_CONTAINER" aura_product_build_ci 'product build'
BUILD_PG_PORT="$(docker port "$BUILD_PG_CONTAINER" 5432/tcp | tail -1)"; BUILD_PG_PORT="${BUILD_PG_PORT##*:}"
# Exercise the shipped orchestrator against the isolated CI containers.
run_module_gate() (
  export PGHOST="$1" PGDATABASE="$2" PGPORT=5432 PGUSER=auraboot PGPASSWORD=auraboot_ci
  export MODULE_ROOT="$3" MODULE_NETWORK="$NETWORK" MODULE_IMAGE="$FLYWAY_IMAGE"
  shift 3
  local tools
  tools="$(mktemp -d "$WORK_ROOT/module-tools.XXXXXXXX")" || exit 1
  cat >"$tools/psql" <<'PSQL'
#!/usr/bin/env bash
exec docker exec -i -e PGDATABASE -e PGUSER -e PGPASSWORD "$PGHOST" psql "$@"
PSQL
  cat >"$tools/flyway" <<'FLYWAY'
#!/usr/bin/env bash
exec docker run --rm --network "$MODULE_NETWORK" \
  -v "$MODULE_ROOT/migrations:$MODULE_ROOT/migrations:ro" \
  -v "$MODULE_SOURCE:$MODULE_SOURCE:ro" \
  -e FLYWAY_URL -e FLYWAY_USER -e FLYWAY_PASSWORD "$MODULE_IMAGE" "$@"
FLYWAY
  chmod +x "$tools/psql" "$tools/flyway"
  export MODULE_SOURCE="$PRODUCT_ROOT/migrations/$AURA_PRODUCT_MIGRATION_OWNER"
  PATH="$tools:$PATH" node "$MODULE_ROOT/bin/application/module-migrate.mjs" "$MODULE_ROOT" migrate "$@"
)
if [[ "${AURA_PRODUCT_MIGRATION_MODE:-}" == per-module ]]; then
  run_module_gate "$BUILD_PG_CONTAINER" aura_product_build_ci "$CORE_RELEASE" \
    "$PRODUCT_ROOT/migrations/$AURA_PRODUCT_MIGRATION_OWNER" \
    >"$ARTIFACTS/logs/product-test-flyway.log" 2>&1 || fail 'product test module migration failed'
else
docker run --rm --network "$NETWORK" \
  -v "$CORE_RELEASE/migrations/core":/flyway/core:ro \
  -v "$PRODUCT_ROOT/migrations/$AURA_PRODUCT_MIGRATION_OWNER":/flyway/product:ro \
  "$FLYWAY_IMAGE" -url="jdbc:postgresql://$BUILD_PG_CONTAINER:5432/aura_product_build_ci" \
  -user=auraboot -password=auraboot_ci \
  -locations=filesystem:/flyway/core,filesystem:/flyway/product \
  -table=ab_flyway_schema_history -baselineOnMigrate=false -validateMigrationNaming=true -cleanDisabled=true migrate \
  >"$ARTIFACTS/logs/product-test-flyway.log" 2>&1 || fail 'product test database migration failed'
fi
TEST_EXPECTED_DATABASE=aura_product_build_ci \
TEST_DATABASE_URL="jdbc:postgresql://127.0.0.1:$BUILD_PG_PORT/aura_product_build_ci" \
TEST_DATABASE_USERNAME=auraboot TEST_DATABASE_PASSWORD=auraboot_ci \
SPRING_DATASOURCE_URL="jdbc:postgresql://127.0.0.1:$BUILD_PG_PORT/aura_product_build_ci" \
SPRING_DATASOURCE_USERNAME=auraboot SPRING_DATASOURCE_PASSWORD=auraboot_ci \
AURA_OCI_BUILDER=docker node "$PRODUCT_ROOT/scripts/build-application.mjs" \
  --platform-artifacts "$CORE_RELEASE" --output "$PRODUCT_RELEASE" \
  >"$ARTIFACTS/logs/product-artifacts.log" 2>&1 \
  || fail 'product artifact build failed; see logs/product-artifacts.log'
docker rm -f "$BUILD_PG_CONTAINER" >/dev/null

if [[ "$MUTATION" == locked-plugin-byte ]]; then
  MUTATION_TARGET="$(node -e "const fs=require('node:fs'); const l=JSON.parse(fs.readFileSync(process.argv[1],'utf8')); const a=l.artifacts.find(x=>x.type==='plugin'); if(!a)process.exit(2); process.stdout.write(a.localPath)" "$PRODUCT_RELEASE/application.lock")" \
    || fatal 'controlled mutation could not resolve the locked plugin artifact'
  printf '\nAURA_CONTROLLED_RELEASE_MUTATION\n' >>"$PRODUCT_RELEASE/$MUTATION_TARGET"
  if node "$PRODUCT_RELEASE/bin/application/application-artifact-verifier.mjs" \
      --lock "$PRODUCT_RELEASE/application.lock" --artifact-root "$PRODUCT_RELEASE" \
      >"$ARTIFACTS/logs/mutation-verifier.log" 2>&1; then
    fatal 'controlled locked-plugin mutation was not rejected'
  fi
  grep -q 'checksum mismatch' "$ARTIFACTS/logs/mutation-verifier.log" \
    || fatal 'controlled mutation failed for a reason other than checksum mismatch'
  node - "$ARTIFACTS/mutation-receipt.json" "$AURA_PRODUCT_ID" "$CORE_SHA" "$PRODUCT_SHA" "$MUTATION_TARGET" "$ARTIFACTS" <<'NODE'
const [path, product, coreCommit, productCommit, target, evidenceRoot] = process.argv.slice(2);
const receipt = { schemaVersion: 1, status: 'EXPECTED_RED', mutation: 'locked-plugin-byte',
  detectedBy: 'application-artifact-verifier', reason: 'checksum mismatch', product,
  coreCommit, productCommit, target, evidenceRoot, verifierLog: 'logs/mutation-verifier.log',
  releaseImagePushed: false, finishedAt: new Date().toISOString() };
require('node:fs').writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`);
NODE
  fail 'controlled locked-plugin mutation was correctly rejected (expected red)'
fi

OCI_TAR="$WORK_ROOT/product-image.oci.tar"
tar -C "$PRODUCT_RELEASE/$AURA_PRODUCT_IMAGE_LAYOUT" -cf "$OCI_TAR" .
LOAD_OUTPUT="$(docker load --input "$OCI_TAR")" || fail 'Docker could not load the OCI image'
printf '%s\n' "$LOAD_OUTPUT" >"$ARTIFACTS/logs/docker-load.log"
IMAGE_REF="$(printf '%s\n' "$LOAD_OUTPUT" | sed -n 's/^Loaded image: //p' | tail -1)"
[[ -n "$IMAGE_REF" ]] || IMAGE_REF="$(printf '%s\n' "$LOAD_OUTPUT" | sed -n 's/^Loaded image ID: //p' | tail -1)"
[[ -n "$IMAGE_REF" ]] || fail 'Docker load did not report an image reference'
IMAGE_ID="$(docker image inspect "$IMAGE_REF" --format '{{.Id}}')"
[[ "$IMAGE_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || fail 'loaded image lacks an immutable image ID'

docker run --rm --entrypoint sh "$IMAGE_REF" -ec \
  "test -f /opt/auraboot/runtime/application.jar && test -f /opt/auraboot/application.lock && test -f /opt/auraboot/artifact-catalog.json && test -x /opt/auraboot/bin/$AURA_PRODUCT_ID-env.sh && test -f /opt/auraboot/bin/application/application-artifact-verifier.mjs && test -d /opt/auraboot/plugins && test -d /opt/auraboot/config/core-meta && test -d /opt/auraboot/config && test -d /opt/auraboot/migrations/core && test -d /opt/auraboot/migrations/$AURA_PRODUCT_MIGRATION_OWNER && test -d /opt/auraboot/web" \
  >"$ARTIFACTS/logs/payload-check.log" 2>&1 || fail 'release image payload is incomplete'
IMAGE_PAYLOAD_ROOT="$WORK_ROOT/image-payload"
mkdir "$IMAGE_PAYLOAD_ROOT"
docker create --name "$PAYLOAD_CONTAINER" "$IMAGE_REF" >/dev/null \
  || fail 'release image payload container could not be created'
docker cp "$PAYLOAD_CONTAINER:/opt/auraboot/." "$IMAGE_PAYLOAD_ROOT/" \
  >>"$ARTIFACTS/logs/payload-check.log" 2>&1 || fail 'release image payload could not be extracted'
docker rm "$PAYLOAD_CONTAINER" >/dev/null
RUNTIME_LOCAL_PATH="$(node -e "const fs=require('node:fs');const l=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));const a=l.artifacts.find(x=>x.type==='runtime');if(!a)process.exit(2);process.stdout.write(a.localPath)" "$PRODUCT_RELEASE/application.lock")" \
  || fatal 'application.lock has no runtime artifact'
cmp "$PRODUCT_RELEASE/$RUNTIME_LOCAL_PATH" "$IMAGE_PAYLOAD_ROOT/runtime/application.jar" \
  >>"$ARTIFACTS/logs/payload-check.log" 2>&1 || fail 'release image runtime differs from the locked release payload'
for payload_directory in plugins config migrations web bin; do
  diff -qr "$PRODUCT_RELEASE/$payload_directory" "$IMAGE_PAYLOAD_ROOT/$payload_directory" \
    >>"$ARTIFACTS/logs/payload-check.log" 2>&1 || fail "release image $payload_directory differs from the locked release payload"
done
for payload_file in application.lock artifact-catalog.json sbom.cdx.json; do
  cmp "$PRODUCT_RELEASE/$payload_file" "$IMAGE_PAYLOAD_ROOT/$payload_file" \
    >>"$ARTIFACTS/logs/payload-check.log" 2>&1 || fail "release image $payload_file differs from the locked release payload"
done
node "$CORE_ROOT/scripts/application/verify-release-registration-payload.mjs" \
  "$PRODUCT_RELEASE" "$IMAGE_PAYLOAD_ROOT" "$EXPECT_RELEASE_REGISTRATION" \
  >>"$ARTIFACTS/logs/payload-check.log" 2>&1 || fail 'release registration payload contract failed'
cmp "$PRODUCT_ROOT/app.yaml" "$IMAGE_PAYLOAD_ROOT/app.yaml" \
  >>"$ARTIFACTS/logs/payload-check.log" 2>&1 || fail 'release image app.yaml differs from the exact product source'

docker run -d --name "$PG_CONTAINER" --network "$NETWORK" -p 127.0.0.1::5432 \
  -e POSTGRES_USER=auraboot -e POSTGRES_PASSWORD=auraboot_ci -e POSTGRES_DB=aura_product_ci \
  "$PG_IMAGE" >/dev/null || fatal 'PostgreSQL container failed to start'
wait_for_final_postgres "$PG_CONTAINER" aura_product_ci 'runtime'
PG_PORT="$(docker port "$PG_CONTAINER" 5432/tcp | tail -1)"; PG_PORT="${PG_PORT##*:}"

if [[ "${AURA_PRODUCT_MIGRATION_MODE:-}" == per-module ]]; then
  run_module_gate "$PG_CONTAINER" aura_product_ci "$PRODUCT_RELEASE" \
    >"$ARTIFACTS/logs/flyway.log" 2>&1 || fail 'fresh module migration failed'
  if [[ -n "$ACCEPTANCE_MIGRATIONS_REL" ]]; then
    docker run --rm --network "$NETWORK" "${ACCEPTANCE_MIGRATION_ARGS[@]}" \
      "$FLYWAY_IMAGE" -url="jdbc:postgresql://$PG_CONTAINER:5432/aura_product_ci" \
      -user=auraboot -password=auraboot_ci -locations=filesystem:/flyway/acceptance \
      -table=ab_acceptance_flyway_history -baselineOnMigrate=true -baselineVersion=0 \
      -validateMigrationNaming=true -cleanDisabled=true migrate \
      >>"$ARTIFACTS/logs/flyway.log" 2>&1 || fail 'acceptance migrations failed'
  fi
else
docker run --rm --network "$NETWORK" \
  -v "$PRODUCT_RELEASE/migrations/core":/flyway/core:ro \
  -v "$PRODUCT_RELEASE/migrations/$AURA_PRODUCT_MIGRATION_OWNER":/flyway/product:ro \
  "${ACCEPTANCE_MIGRATION_ARGS[@]}" \
  "$FLYWAY_IMAGE" -url="jdbc:postgresql://$PG_CONTAINER:5432/aura_product_ci" \
  -user=auraboot -password=auraboot_ci \
  -locations="$FLYWAY_RUNTIME_LOCATIONS" \
  -table=ab_flyway_schema_history -baselineOnMigrate=false -validateMigrationNaming=true -cleanDisabled=true migrate \
  >"$ARTIFACTS/logs/flyway.log" 2>&1 || fail 'fresh database migration failed; see logs/flyway.log'
fi
if [[ -n "$ACCEPTANCE_MIGRATIONS_REL" ]]; then
  [[ ! -e "$PRODUCT_RELEASE/$ACCEPTANCE_MIGRATIONS_REL" && ! -e "$IMAGE_PAYLOAD_ROOT/$ACCEPTANCE_MIGRATIONS_REL" ]] \
    || fail 'acceptance migrations leaked into the release payload'
  node - "$ARTIFACTS/acceptance-migrations.json" "$ACCEPTANCE_MIGRATIONS_REL" "$FIXTURE_DIGEST" "$PRODUCT_SHA" <<'NODE'
const fs = require('node:fs');
const [file, directory, fixtureDigest, sourceCommit] = process.argv.slice(2);
fs.writeFileSync(file, JSON.stringify({schemaVersion:1, scope:'isolated-acceptance-only', directory,
  fixtureDigest, sourceCommit, packagedInRelease:false, executionLog:'logs/flyway.log'}, null, 2)+'\n');
NODE
fi


RUNTIME_DB_ROLE=aura_runtime_ci
REGISTRATION_DB_ROLE=aura_registry_ci
PUBLISH_DB_ROLE=aura_publisher_ci
PUBLISH_DB_PASSWORD="$(openssl rand -hex 24)"
RUNTIME_DB_PASSWORD="$(openssl rand -hex 24)"
REGISTRATION_DB_PASSWORD="$(openssl rand -hex 24)"
DATABASE_ROLE_SQL="$WORK_ROOT/database-roles.sql"
umask 077
cat >"$DATABASE_ROLE_SQL" <<SQL
CREATE ROLE $RUNTIME_DB_ROLE LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '$RUNTIME_DB_PASSWORD';
CREATE ROLE $PUBLISH_DB_ROLE LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '$PUBLISH_DB_PASSWORD';
CREATE ROLE $REGISTRATION_DB_ROLE LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '$REGISTRATION_DB_PASSWORD';
GRANT CONNECT ON DATABASE aura_product_ci TO $RUNTIME_DB_ROLE, $REGISTRATION_DB_ROLE, $PUBLISH_DB_ROLE;
GRANT USAGE ON SCHEMA public TO $RUNTIME_DB_ROLE;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO $RUNTIME_DB_ROLE;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO $RUNTIME_DB_ROLE;
SQL
docker exec -i "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -U auraboot -d aura_product_ci \
  <"$DATABASE_ROLE_SQL" >"$ARTIFACTS/logs/database-roles.log" 2>&1 \
  || fail 'isolated runtime and registry database roles could not be created'
OWNER_DB_ROLE="$(docker exec "$PG_CONTAINER" psql -U auraboot -d aura_product_ci -tAX -c \
  "SELECT tableowner FROM pg_tables WHERE schemaname='public' AND tablename='ab_application'")"
node "$CORE_ROOT/scripts/application/registry-role-policy.mjs" \
  public "$RUNTIME_DB_ROLE" "$REGISTRATION_DB_ROLE" "$OWNER_DB_ROLE" \
  | docker exec -i "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -U auraboot -d aura_product_ci \
    >>"$ARTIFACTS/logs/database-roles.log" 2>&1 \
  || fail 'least-privilege registry database policy could not be applied'
node "$CORE_ROOT/scripts/application/dynamic-publication-role-policy.mjs" \
  public "$RUNTIME_DB_ROLE" "$PUBLISH_DB_ROLE" "$REGISTRATION_DB_ROLE" "$OWNER_DB_ROLE" \
  | docker exec -i "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -U auraboot -d aura_product_ci \
    >>"$ARTIFACTS/logs/database-roles.log" 2>&1 \
  || fail 'controlled dynamic publication database policy could not be applied'
rm -f "$DATABASE_ROLE_SQL"

LOCK_IDENTITY="$(node -e "const fs=require('node:fs');process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1],'utf8')).identity)" "$PRODUCT_RELEASE/application.lock")"
APP_VERSION="$(node -e "const fs=require('node:fs');process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1],'utf8')).application.version)" "$PRODUCT_RELEASE/application.lock")"
LAYOUT_DIGEST="$(node -e "const r=require(process.argv[1]);process.stdout.write((r.image&&r.image.digest)||'')" "$PRODUCT_RELEASE/release-receipt.json")"
JWT_SECRET="$(openssl rand -hex 32)"; SESSION_SECRET="$(openssl rand -hex 32)"; ADMIN_PASSWORD="$(openssl rand -base64 24 | tr -d '\n')Aa1!"
OPEN_PLATFORM_SIGNING_KEY="$(openssl rand -hex 32)"
RUNTIME_CRYPTO_ENV_FILE="$WORK_ROOT/runtime-crypto.env"
create_verification_crypto_env "$RUNTIME_CRYPTO_ENV_FILE" || fatal 'private verification encryption configuration failed'
WEB_PORT="$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()')"
REGISTRATION_PASSWORD_FILE="$WORK_ROOT/registry-registration-password"
printf '%s\n' "$REGISTRATION_DB_PASSWORD" >"$REGISTRATION_PASSWORD_FILE"
# Only the explicit publication phase receives dynamic-schema credentials.
# The acceptance runtime uses the distinct account without schema CREATE or table ownership.
start_application_phase() {
  local container="$1" db_role="$2" db_password="$3" phase="$4"
  docker run -d --name "$container" --network "$NETWORK" -p 127.0.0.1::6443 \
    --env-file "$RUNTIME_CRYPTO_ENV_FILE" \
    -v "$REGISTRATION_PASSWORD_FILE":/run/secrets/aura-registry-password:ro \
    -e SERVER_PORT=6443 -e SPRING_PROFILES_ACTIVE=community \
    -e SPRING_DATASOURCE_URL="jdbc:postgresql://$PG_CONTAINER:5432/aura_product_ci" \
    -e SPRING_DATASOURCE_USERNAME="$db_role" -e SPRING_DATASOURCE_PASSWORD="$db_password" \
    -e AURA_APPLICATION_MODE=application -e AURABOOT_BOOTSTRAP_ENABLED=false -e AURABOOT_DEMO_SEED=false \
    -e JWT_SECRET="$JWT_SECRET" -e JAVA_TOOL_OPTIONS=-Daura.plugins.dir=/opt/auraboot/plugins \
    -e AURA_APPLICATION_ID="$AURA_PRODUCT_ID" -e AURA_APPLICATION_VERSION="$APP_VERSION" \
    -e AURA_APPLICATION_LOCK_IDENTITY="$LOCK_IDENTITY" -e AURA_APPLICATION_SOURCE_COMMIT="$PRODUCT_SHA" \
    -e AURA_APPLICATION_IMAGE_DIGEST="$LAYOUT_DIGEST" \
    -e AURA_REGISTRY_REGISTRATION_JDBC_URL="jdbc:postgresql://$PG_CONTAINER:5432/aura_product_ci" \
    -e AURA_REGISTRY_REGISTRATION_USERNAME="$REGISTRATION_DB_ROLE" \
    -e AURA_REGISTRY_REGISTRATION_PASSWORD_FILE=/run/secrets/aura-registry-password \
    "${SIGNATURE_ENV[@]}" \
    "${CORPUS_CONTAINER_ARGS[@]}" \
    "$IMAGE_REF" \
    --cors.allowed-origins="http://127.0.0.1:$WEB_PORT" \
    --open-platform.protocol-signing-key="$OPEN_PLATFORM_SIGNING_KEY" \
    "${RUNTIME_ARGS[@]}" >/dev/null || fail 'application image failed to start'
  APP_PORT="$(docker port "$container" 6443/tcp | tail -1)"; APP_PORT="${APP_PORT##*:}"
  for attempt in $(seq 1 90); do
    curl -fsS "http://127.0.0.1:$APP_PORT/actuator/health" | grep -q '"status":"UP"' && break
    [[ "$attempt" -lt 90 ]] || { docker logs "$container" >"$ARTIFACTS/logs/$phase-startup.log" 2>&1; fail 'application image never became healthy'; }
    sleep 2
  done

  COMMON_ENV=(AURA_APP_ARTIFACT_ROOT="$PRODUCT_RELEASE" AURA_SERVER_ARTIFACT_ROOT=/opt/auraboot AURA_STATE_ROOT="$STATE_ROOT" AURA_BACKEND_PORT="$APP_PORT" AURA_WEB_PORT="$WEB_PORT" PGHOST=127.0.0.1 PGPORT="$PG_PORT" PGDATABASE=aura_product_ci PGUSER="$db_role" PGPASSWORD="$db_password" ADMIN_EMAIL=admin@auraboot.local ADMIN_PASSWORD="$ADMIN_PASSWORD" SESSION_SECRET="$SESSION_SECRET" JWT_SECRET="$JWT_SECRET" OPEN_PLATFORM_SIGNING_KEY="$OPEN_PLATFORM_SIGNING_KEY" PUBLIC_URL="http://127.0.0.1:$WEB_PORT")
}
start_application_phase "$PUBLISH_CONTAINER" "$PUBLISH_DB_ROLE" "$PUBLISH_DB_PASSWORD" publication
env "${COMMON_ENV[@]}" "$PRODUCT_RELEASE/$AURA_PRODUCT_LIFECYCLE" init-core >"$ARTIFACTS/logs/init-core.log" 2>&1 || fail 'explicit core initialization failed'
env "${COMMON_ENV[@]}" "$PRODUCT_RELEASE/$AURA_PRODUCT_LIFECYCLE" publish >"$ARTIFACTS/logs/publish.log" 2>&1 || fail 'explicit product publish failed'
RELEASE_ID=''
RELEASE_BINDING_COUNT=0
if [[ "$EXPECT_RELEASE_REGISTRATION" == 1 ]]; then
  [[ -f "$STATE_ROOT/release-id" ]] || fail 'product lifecycle did not record the exact Release ID'
  RELEASE_ID="$(cat "$STATE_ROOT/release-id")"
  [[ "$RELEASE_ID" =~ ^[0-9A-HJKMNP-TV-Z]{26}$ ]] || fail 'product lifecycle recorded an invalid Release ID'
  RELEASE_BINDING="$(docker exec "$PG_CONTAINER" psql -U auraboot -d aura_product_ci -tAX -F '|' -c \
    "select r.source_lock_identity,(select count(*) from ab_tenant_application_binding b where b.current_release_id=r.release_id and b.status='active') from ab_application_release r where r.release_id='$RELEASE_ID'")"
  [[ "$RELEASE_BINDING" == "$LOCK_IDENTITY|1" ]] \
    || fail "image/Release/binding identity mismatch: release=$RELEASE_ID result=${RELEASE_BINDING:-missing}"
  RELEASE_BINDING_COUNT=1
fi
if [[ -n "$FIXTURE_REL" ]]; then
  info "injecting exact-commit acceptance fixture $FIXTURE_REL ($FIXTURE_DIGEST)"
  docker exec "$PUBLISH_CONTAINER" mkdir -p /tmp/aura-release-fixtures
  git -C "$PRODUCT_ROOT" archive "$PRODUCT_SHA" "$FIXTURE_REL" \
    | docker cp - "$PUBLISH_CONTAINER:/tmp/aura-release-fixtures" \
    || fail 'release acceptance fixture injection failed'
  env "${COMMON_ENV[@]}" AURA_RELEASE_FIXTURE_ROOT="$FIXTURE_CONTAINER_ROOT" \
    AURA_RELEASE_FIXTURE_SOURCE_ROOT="$PRODUCT_ROOT/$FIXTURE_REL" \
    "$PRODUCT_RELEASE/$AURA_PRODUCT_LIFECYCLE" publish-fixture \
    >"$ARTIFACTS/logs/publish-fixture.log" 2>&1 \
    || fail 'explicit release acceptance fixture publish failed'
fi
docker logs "$PUBLISH_CONTAINER" >"$ARTIFACTS/logs/publication.log" 2>&1
docker stop "$PUBLISH_CONTAINER" >/dev/null || fail 'publication container failed to stop'
start_application_phase "$APP_CONTAINER" "$RUNTIME_DB_ROLE" "$RUNTIME_DB_PASSWORD" runtime
ROLE_SEPARATION="$(docker exec "$PG_CONTAINER" psql -U auraboot -d aura_product_ci -tAX -F '|' -c \
  "SELECT has_schema_privilege('$RUNTIME_DB_ROLE','public','CREATE'), has_schema_privilege('$REGISTRATION_DB_ROLE','public','CREATE'), has_schema_privilege('$PUBLISH_DB_ROLE','public','CREATE'), has_table_privilege('$PUBLISH_DB_ROLE','ab_application','INSERT'), (SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tableowner='$RUNTIME_DB_ROLE')")"
printf '%s\n' "$ROLE_SEPARATION" >"$ARTIFACTS/logs/publication-role-separation.log"
[[ "$ROLE_SEPARATION" == 'f|f|t|f|0' ]] || fail 'publication/runtime database authority separation failed'
env "${COMMON_ENV[@]}" "$PRODUCT_RELEASE/$AURA_PRODUCT_LIFECYCLE" start-web >"$ARTIFACTS/logs/web.log" 2>&1 || fail 'release Web BFF failed to start'
mkdir -p "$STATE_ROOT"; docker logs "$APP_CONTAINER" >"$STATE_ROOT/runtime.log" 2>&1
env "${COMMON_ENV[@]}" "$PRODUCT_RELEASE/$AURA_PRODUCT_LIFECYCLE" verify >"$ARTIFACTS/logs/verify.log" 2>&1 || fail 'artifact identity verification failed'

INTERNAL_API_ARTIFACTS="$ARTIFACTS/internal-api"
mkdir "$INTERNAL_API_ARTIFACTS" || fatal 'internal API evidence must be a fresh directory'
# The product has already completed its own init/publish lifecycle. Authenticate
# only for capture; never run the community bootstrap against this database.
env ADMIN_EMAIL=admin@auraboot.local ADMIN_PASSWORD="$ADMIN_PASSWORD" \
  python3 "$CORE_ROOT/scripts/ci/capture-internal-document.py" \
    --base-url "http://127.0.0.1:$APP_PORT" \
    --output "$INTERNAL_API_ARTIFACTS/openapi.json" \
    --receipt "$INTERNAL_API_ARTIFACTS/capture.json" \
    >"$ARTIFACTS/logs/internal-api-capture.log" 2>&1 \
    || fail 'authenticated release-image internal API capture failed'
node "$CORE_ROOT/scripts/internal-api/drift.mjs" "$INTERNAL_API_ARTIFACTS/openapi.json" \
  "$INTERNAL_API_ARTIFACTS/core-drift.json" --core-operations \
  >"$ARTIFACTS/logs/internal-api-drift.log" 2>&1 \
  || fail 'release-image Core API operation closure drifted'

env "${PRODUCT_PNPM_ENV[@]}" pnpm --dir "$PRODUCT_ROOT" install --frozen-lockfile --ignore-scripts >"$ARTIFACTS/logs/pnpm-install.log" 2>&1 || fatal 'product test dependencies unavailable'
# Run the locked browser on a supported distribution while retaining the host
# test driver and fixture processes. Source and dependencies are read-only.
# A private network namespace keeps Chromium independent of unrelated host
# interface churn. Playwright exposes only the driver loopback network, preserving
# application URLs and Origin without sharing the host network namespace.
docker pull "$PLAYWRIGHT_IMAGE" >"$ARTIFACTS/logs/playwright-image.log" 2>&1 \
  || fatal 'locked Playwright image is unavailable'
PLAYWRIGHT_PACKAGE="$(cd "$PRODUCT_ROOT" && node -p "require.resolve('playwright/package.json', {paths:[require.resolve('@playwright/test')]})")"
PLAYWRIGHT_VERSION="$(node -p "require(process.argv[1]).version" "$PLAYWRIGHT_PACKAGE")"
PLAYWRIGHT_IMAGE_VERSION="$(docker run --rm --entrypoint node "$PLAYWRIGHT_IMAGE" -p "JSON.parse(require('fs').readFileSync('/ms-playwright/.docker-info','utf8')).driverVersion")"
printf 'driver=%s\nimageDriver=%s\nimage=%s\n' "$PLAYWRIGHT_VERSION" "$PLAYWRIGHT_IMAGE_VERSION" "$PLAYWRIGHT_IMAGE" >"$ARTIFACTS/logs/playwright-version.log"
[[ "$PLAYWRIGHT_VERSION" == "$PLAYWRIGHT_IMAGE_VERSION" ]] || fatal "locked Playwright and image versions differ: driver=$PLAYWRIGHT_VERSION image=$PLAYWRIGHT_IMAGE_VERSION"
PLAYWRIGHT_PORT="$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")"
docker run -d --name "$PLAYWRIGHT_CONTAINER" --label "aura.ci.job=$AURA_CI_JOB_ID" --init --network "$NETWORK" --shm-size=2g \
  -p "127.0.0.1:$PLAYWRIGHT_PORT:$PLAYWRIGHT_PORT" \
  --user "$(id -u):$(id -g)" -e HOME=/tmp -e PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
  -v "$PRODUCT_ROOT:$PRODUCT_ROOT:ro" -w "$PRODUCT_ROOT" --entrypoint node \
  "$PLAYWRIGHT_IMAGE" "${PLAYWRIGHT_PACKAGE%/package.json}/cli.js" \
  run-server --host 0.0.0.0 --port "$PLAYWRIGHT_PORT" \
  >"$ARTIFACTS/logs/playwright-server-start.log" 2>&1 || fatal 'Playwright server failed to start'
export PW_TEST_CONNECT_WS_ENDPOINT="ws://127.0.0.1:$PLAYWRIGHT_PORT/"
export PW_TEST_CONNECT_EXPOSE_NETWORK='<loopback>'
[[ "$(docker inspect --format '{{.HostConfig.NetworkMode}}' "$PLAYWRIGHT_CONTAINER")" == "$NETWORK" ]] \
  || fatal 'Playwright browser is outside the isolated release network'
for attempt in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$PLAYWRIGHT_PORT/" >/dev/null; then break; fi
  [[ "$attempt" -lt 30 ]] || fatal 'Playwright server never became ready'
  sleep 1
done
printf 'version=%s\nimage=%s\nendpoint=%s\nnetwork=%s\nexpose_network=%s\n' \
  "$PLAYWRIGHT_VERSION" "$PLAYWRIGHT_IMAGE" "$PW_TEST_CONNECT_WS_ENDPOINT" "$NETWORK" "$PW_TEST_CONNECT_EXPOSE_NETWORK" \
  >"$ARTIFACTS/playwright-environment.txt"
env "${COMMON_ENV[@]}" PLAYWRIGHT_BASE_URL="http://127.0.0.1:$WEB_PORT" PW_SKIP_WEBSERVER=1 \
  PW_ARTIFACT_DIR="$ARTIFACTS/e2e/artifacts" PW_RESULTS_JSON="$ARTIFACTS/e2e/results.json" \
  pnpm --dir "$PRODUCT_ROOT" exec playwright test --config playwright.release.config.ts \
  >"$ARTIFACTS/logs/playwright.log" 2>&1 || fail 'release-image browser journey failed'
node "$CORE_ROOT/scripts/application/create-release-screenshot-manifest.mjs" \
  --root "$ARTIFACTS/e2e/artifacts" --output "$ARTIFACTS/e2e/screenshot-manifest.json" \
  --required "$AURA_RELEASE_SCREENSHOT_IDS" --product "$AURA_PRODUCT_ID" \
  --core-commit "$CORE_SHA" --product-commit "$PRODUCT_SHA" --image-digest "$IMAGE_ID" \
  >"$ARTIFACTS/logs/screenshot-manifest.log" 2>&1 \
  || fail 'required release screenshots are incomplete or invalid'

if [[ -n "$CORPUS_CONFIG" ]]; then
  mkdir -p "$ARTIFACTS/corpus"
  CORPUS_ENV=("${COMMON_ENV[@]}" PLAYWRIGHT_BASE_URL="http://127.0.0.1:$WEB_PORT"
    BACKEND_URL="http://127.0.0.1:$APP_PORT" BFF_URL="http://127.0.0.1:$WEB_PORT"
    BE_PORT="$APP_PORT" BFF_PORT="$WEB_PORT" VITE_PORT="$WEB_PORT" PW_SKIP_WEBSERVER=1
    SVCH_FIXTURE_HOST=aura-ci-fixture-host
    PW_CORPUS_STORAGE_STATE="$STATE_ROOT/corpus-admin.json"
    PW_ADMIN_STORAGE_STATE="$STATE_ROOT/corpus-admin.json")
  env "${CORPUS_ENV[@]}" pnpm --dir "$PRODUCT_ROOT" exec playwright test \
    --config "$CORPUS_CONFIG" --list --reporter=json \
    >"$ARTIFACTS/corpus/collection.json" 2>"$ARTIFACTS/logs/corpus-collection.log" \
    || fail 'business corpus collection failed'
  if [[ -n "$CORPUS_PREFLIGHT_SPEC" ]]; then
    env "${CORPUS_ENV[@]}" PLAYWRIGHT_JSON_OUTPUT_FILE="$ARTIFACTS/corpus/preflight-results.json" \
      pnpm --dir "$PRODUCT_ROOT" exec playwright test --config "$CORPUS_CONFIG" "${CORPUS_PREFLIGHT_ARGS[@]}" \
      --reporter=line,json --output "$ARTIFACTS/corpus/preflight-artifacts" \
      >"$ARTIFACTS/logs/corpus-preflight.log" 2>&1 || fail 'corpus dependency preflight failed before full business execution'
    node - "$ARTIFACTS/corpus/preflight-results.json" "$CORPUS_PREFLIGHT_COUNT" <<'NODE'
const fs = require('node:fs');
const report = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const stats = report.stats;
if (stats.expected !== Number(process.argv[3]) || stats.unexpected || stats.skipped || stats.flaky) throw new Error('corpus preflight denominator or outcome changed');
const tests = [];
function visit(suite) {
  for (const spec of suite.specs ?? []) tests.push(...(spec.tests ?? []));
  for (const child of suite.suites ?? []) visit(child);
}
for (const suite of report.suites ?? []) visit(suite);
if (report.errors?.length || tests.length !== Number(process.argv[3]) || tests.some(test =>
  test.status !== 'expected' || test.results?.length !== 1 || test.results[0].status !== 'passed'
  || (test.results[0].retry ?? 0) !== 0)) throw new Error('corpus preflight requires every declared case to pass exactly once');
NODE
  fi
  corpus_status=0
  env "${CORPUS_ENV[@]}" PLAYWRIGHT_JSON_OUTPUT_FILE="$ARTIFACTS/corpus/results.json" \
    pnpm --dir "$PRODUCT_ROOT" exec playwright test --config "$CORPUS_CONFIG" \
    --reporter=line,json --output "$ARTIFACTS/corpus/artifacts" \
    >"$ARTIFACTS/logs/corpus.log" 2>&1 || corpus_status=$?
  node "$PRODUCT_ROOT/$CORPUS_VERIFIER" "$ARTIFACTS/corpus/collection.json" \
    "$ARTIFACTS/corpus/results.json" "$ARTIFACTS/corpus/reconciliation.json" \
    || fail 'business corpus contains failures, skips, retries or missing cases'
  [[ "$corpus_status" -eq 0 ]] || fail 'business corpus runner failed'
fi

PULLED_IMAGE_ID=''
if [[ "$PUBLISH_REGISTRY" == 1 ]]; then
  REGISTRY_HOST="${AURA_RELEASE_REGISTRY%%/*}"
  REGISTRY_REPOSITORY="${AURA_RELEASE_REGISTRY%/}/$AURA_PRODUCT_ID"
  REGISTRY_IMAGE="$REGISTRY_REPOSITORY:${LAYOUT_DIGEST#sha256:}"
  install -d -m 0700 "$DOCKER_CONFIG_ROOT"
  docker --config "$DOCKER_CONFIG_ROOT" login "$REGISTRY_HOST" \
    --username "$AURA_RELEASE_REGISTRY_USERNAME" --password-stdin \
    <"$AURA_RELEASE_REGISTRY_PASSWORD_FILE" >"$ARTIFACTS/logs/docker-login.log" 2>&1 \
    || fatal 'release registry login failed'
  docker tag "$IMAGE_REF" "$REGISTRY_IMAGE"
  docker --config "$DOCKER_CONFIG_ROOT" push "$REGISTRY_IMAGE" \
    >"$ARTIFACTS/logs/docker-push.log" 2>&1 || fatal 'validated release image push failed'
  PUSH_DIGEST="$(sed -n 's/.*digest: \(sha256:[0-9a-f]\{64\}\).*/\1/p' "$ARTIFACTS/logs/docker-push.log" | tail -1)"
  [[ "$PUSH_DIGEST" == "$LAYOUT_DIGEST" ]] \
    || fail "registry digest mismatch: layout=$LAYOUT_DIGEST pushed=${PUSH_DIGEST:-missing}"
  REGISTRY_DIGEST_REF="$REGISTRY_REPOSITORY@$PUSH_DIGEST"
  docker image rm "$REGISTRY_IMAGE" >/dev/null 2>&1 || true
  docker --config "$DOCKER_CONFIG_ROOT" pull "$REGISTRY_DIGEST_REF" \
    >"$ARTIFACTS/logs/docker-pull.log" 2>&1 || fatal 'release image digest pull failed'
  PULLED_IMAGE_ID="$(docker image inspect "$REGISTRY_DIGEST_REF" --format '{{.Id}}')"
  [[ "$PULLED_IMAGE_ID" == "$IMAGE_ID" ]] \
    || fail "registry pull changed image identity: loaded=$IMAGE_ID pulled=$PULLED_IMAGE_ID"
  docker run --rm --entrypoint sh "$REGISTRY_DIGEST_REF" -ec \
    'test -f /opt/auraboot/application.lock && test -f /opt/auraboot/artifact-catalog.json' \
    >"$ARTIFACTS/logs/registry-payload-check.log" 2>&1 \
    || fail 'registry-pulled image payload is incomplete'
  docker --config "$DOCKER_CONFIG_ROOT" logout "$REGISTRY_HOST" >/dev/null 2>&1 || true
  find "$DOCKER_CONFIG_ROOT" -depth -delete
fi

cp "$CORE_RELEASE/release-receipt.json" "$ARTIFACTS/core-build-receipt.json"
cp "$PRODUCT_RELEASE/release-receipt.json" "$ARTIFACTS/product-build-receipt.json"
cp "$PRODUCT_RELEASE/application.lock" "$ARTIFACTS/application.lock"
cp "$PRODUCT_RELEASE/artifact-catalog.json" "$ARTIFACTS/artifact-catalog.json"
cp "$PRODUCT_RELEASE/sbom.cdx.json" "$ARTIFACTS/sbom.cdx.json"
if [[ "$EXPECT_RELEASE_REGISTRATION" == 1 ]]; then
  cp "$STATE_ROOT/release-control-receipt.json" "$ARTIFACTS/release-control-receipt.json"
fi
python3 - "$ARTIFACTS/release-image-receipt.json" "$AURA_PRODUCT_ID" "$CORE_SHA" "$PRODUCT_SHA" "$LOCK_IDENTITY" "$LAYOUT_DIGEST" "$IMAGE_ID" "$REGISTRY_DIGEST_REF" "$PULLED_IMAGE_ID" "$AURA_CI_BUILDER_ID" "$AURA_CI_JOB_ID" "$FIXTURE_REL" "$FIXTURE_DIGEST" "$ARTIFACTS" "$APP_CONTAINER" "$PG_CONTAINER" "$WEB_PORT" "$PUBLISH_REGISTRY" "$EXPECT_RELEASE_REGISTRATION" "$RELEASE_ID" "$RELEASE_BINDING_COUNT" <<'PY'
import datetime, json, os, sys
from hashlib import sha256
path, product, core, source, lock, layout, image_id, registry_image, pulled_id, builder, job, fixture_path, fixture_digest, evidence_root, app_container, pg_container, web_port, publish_registry, expect_release, release_id, binding_count = sys.argv[1:]
def digest(relative_path):
    with open(f"{evidence_root}/{relative_path}", "rb") as stream:
        return "sha256:" + sha256(stream.read()).hexdigest()
receipt = {"schemaVersion": 1, "status": "PASS", "product": product,
           "coreCommit": core, "productCommit": source, "lockIdentity": lock,
           "ociLayoutDigest": layout, "loadedImageId": image_id, "builder": builder,
           "publication": {"mode": "remote-registry" if publish_registry == "1" else "ci-local-oci",
                           "remoteRegistryRequested": publish_registry == "1",
                           "registryImage": registry_image or None,
                           "registryPulledImageId": pulled_id or None},
           "job": job, "freshDatabase": "PASS", "payload": "PASS",
           "readiness": "PASS", "browserJourney": "PASS",
           "artifacts": {
               "applicationLock": {"path": "application.lock", "digest": digest("application.lock")},
               "artifactCatalog": {"path": "artifact-catalog.json", "digest": digest("artifact-catalog.json")},
               "sbom": {"path": "sbom.cdx.json", "format": "CycloneDX-1.5", "digest": digest("sbom.cdx.json")},
               "coreBuildReceipt": {"path": "core-build-receipt.json", "digest": digest("core-build-receipt.json")},
               "productBuildReceipt": {"path": "product-build-receipt.json", "digest": digest("product-build-receipt.json")}},
           "database": {"engine": "PostgreSQL", "name": "aura_product_ci",
                        "container": pg_container, "fresh": True},
           "runtime": {"applicationContainer": app_container,
                       "webBaseUrl": f"http://127.0.0.1:{web_port}",
                       "lifecycle": "ephemeral-ci"},
           "evidenceRoot": evidence_root,
           "browserResults": "e2e/results.json",
           "screenshotManifest": "e2e/screenshot-manifest.json",
           "logsRoot": "logs",
           "finishedAt": datetime.datetime.now(datetime.timezone.utc).isoformat()}
receipt["applicationRelease"] = {"required": expect_release == "1"}
capture = json.load(open(os.path.join(evidence_root, "internal-api/capture.json")))
contract = json.load(open(os.path.join(evidence_root, "internal-api/core-drift.json")))
document_hash = digest("internal-api/openapi.json").removeprefix("sha256:")
assert capture["verdict"] == contract["verdict"] == "pass"
assert capture["sessionRevoked"] is True and capture["bootstrapExecuted"] is False
assert capture["identityAfterRevocation"] == 401
assert capture["documentSha256"] == contract["observedSha256"] == document_hash
assert contract["claim"] == "captured-core-operation-closure-drift-only" and contract["coreOperations"] > 0
receipt["internalCoreContract"] = {
    "status": "PASS", "claim": contract["claim"], "coreCommit": core, "loadedImageId": image_id,
    "coreOperations": contract["coreOperations"],
    "additionalProductOperations": contract["productAdditionalOperations"],
    "productContractAcceptance": "not-assessed",
    "document": {"path": "internal-api/openapi.json", "digest": "sha256:" + document_hash},
    "capture": {"path": "internal-api/capture.json", "digest": digest("internal-api/capture.json")},
    "comparison": {"path": "internal-api/core-drift.json", "digest": digest("internal-api/core-drift.json")},
}
corpus_receipt = os.path.join(evidence_root, "corpus/reconciliation.json")
if os.path.isfile(corpus_receipt):
    corpus = json.load(open(corpus_receipt))
    receipt["businessCorpus"] = {"status": corpus["status"], "declared": corpus["declared"],
                                "passed": corpus["passed"], "unresolved": corpus["unresolved"],
                                "reconciliation": "corpus/reconciliation.json",
                                "results": "corpus/results.json"}
if expect_release == "1":
    receipt["applicationRelease"].update({
        "releaseId": release_id,
        "sourceLockIdentity": lock,
        "activeBindingCount": int(binding_count),
        "registrationReceipt": {"path": "release-control-receipt.json",
                                "digest": digest("release-control-receipt.json")}})
if fixture_path:
    receipt["acceptanceFixture"] = {"sourcePath": fixture_path,
                                    "sourceCommit": source,
                                    "archiveDigest": fixture_digest,
                                    "includedInReleaseImage": False}
json.dump(receipt, open(path, "w"), indent=2, sort_keys=True)
PY
if [[ "${AURA_RELEASE_EXPORT_PACKAGE:-0}" == 1 ]]; then
  node "$CORE_ROOT/scripts/application/export-product-image.mjs" \
    "$PRODUCT_RELEASE/$AURA_PRODUCT_IMAGE_LAYOUT" "$ARTIFACTS/release-image-receipt.json" \
    || fail 'tested OCI artifact export failed'
fi
if [[ "${AURA_RELEASE_EXPORT_PLATFORM_PACKAGE:-0}" == 1 ]]; then
  node "$CORE_ROOT/scripts/application/platform-artifact-package.mjs" export \
    "$CORE_RELEASE" "$CORE_SHA" "$ARTIFACTS/platform-artifacts.tar" \
    >"$ARTIFACTS/platform-package-receipt.json" \
    || fail 'verified platform artifact export failed'
fi
info "$AURA_PRODUCT_ID release image VERIFIED on Linux CI Docker (image=$IMAGE_ID)"
