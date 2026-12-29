#!/usr/bin/env bash
#
# oss-golden-stack.sh — one-click host-first golden stack for OSS auraboot.
#
# Brings up a host-first stack (zero docker) ready to run real-browser
# golden specs against the code in THIS checkout/worktree, collapsing the ~6 manual
# failure points documented in the enterprise agent-rules e2e-playwright runbook
#   (docs/agent-rules/engineering-gotchas/e2e-playwright.md)
#   §"OSS auraboot host-first 视觉 golden 全栈 bring-up runbook".
#
# It does NOT reset the shared host and NEVER FORCE_HOSTs — it always uses an isolated
# dev.sh runtime (slot-offset DB/redis/kafka). Redis databases share Pub/Sub channels;
# browser acceptance alongside other stacks requires --isolated-redis-port. It does a *minimal* bootstrap (admin + tenant), which
# is enough for designer / page golden that don't need the showcase seed. For golden that
# need the full showcase data, run scripts/oss-reset-and-init.sh separately (dormancy-guarded).
#
# Usage:
#   Development only: --incremental builds requested plugin JARs without clean.
#   --import-only NAME (repeatable) narrows metadata import on a provisioned DB;
#   still list the complete runtime plugin set with --plugin. Omit for full import.
#   ./scripts/oss-golden-stack.sh up   <name> [--slot N] [--runtime-mode development|verification|control|performance] [--system-mode single|multi|hybrid] [--agent-mode with-agent|base] [--web-mode development|production] [--no-frontend] [--no-warm] [--no-redis] [--isolated-redis-port N] [--fresh-db|--require-new-db] [--ttl 6h] [--product-migration-root PATH] [--extra-plugin-root PATH] [--plugin-profile P|--plugin X]
#       --agent-mode: backend composition (default with-agent); base omits the optional AI module.
#       --system-mode: bootstrap mode (default single). An initialized database
#                      must already have this mode; retained data is never converted.
#       --isolated-redis-port: run an owned private Redis endpoint on an unused port
#                   other than 6379. Its persistent data is retained across suspend,
#                   resume and source refresh; --fresh-db resets only this owned DB.
#                   verify-artifacts proves its process, storage and backend connection.
#       --no-warm : keep the frontend but skip the setup/auth/pre-warm step — for goldens
#                   that self-provision accounts and run with --no-deps (no storageState).
#       --fresh-db: drop + recreate the slot's database before applying the snapshot. `up`
#                   otherwise refuses to run on a database that predates the current
#                   snapshot (db/snapshots/schema-current.sql is a pg_dump — plain CREATE
#                   TABLE, so it cannot back-fill columns into tables that already exist).
#       --require-new-db: create an absent database; refuse existing databases without dropping them.
#       --project-delivery-demo: run the public initializer before login on a fresh standalone
#                   evaluation stack. Requires --require-new-db --no-warm; keep test fixtures separate.
#       --product-migration-root: repeatable directory of product-owned V*.sql migrations.
#                   Requires a fresh database flag and applies after the Core snapshot but before backend
#                   startup, recording path + SHA-256 in the runtime state directory.
#       --extra-plugin-root: repeatable explicit fallback after this checkout's OSS plugins;
#                            sibling plugin repositories are never guessed implicitly.
#       --source key=path: explicit owner for each external plugin root; Core binds itself.
#       After an explicit governed primary-source migration, rebind persistent file ownership
#       before up: node scripts/lib/golden-file-storage.mjs rebind-source <name> <new-core-root>
#       <canonical-aura> <completed-generation> --dry-run, then the same with --expect <marker-sha>.
#       This separate stopped-store CAS preserves bytes and paths; up never adopts another lease.
#       --workspace-source-root: bind the immutable `workspace` source identity from this
#                   clean frozen checkout instead of leaving the shared control root
#                   unbound. The management entry (canonical aura CLI) is unaffected; the
#                   frozen source-set is pinned, so shared-main advances no longer
#                   invalidate the runtime. Re-uping a runtime whose source-set was bound
#                   this way requires the flag again; rejected checkouts (missing,
#                   non-git, dirty, or the control root itself) fail closed.
#       --report-renderer: wire the WYSIWYG PDF report renderer (DDR-2026-06-21) into the
#                   backend via a registered receipt (report-renderer.env in the runtime
#                   state dir; suspend/resume replays it). Fails closed when tsx, cli.ts
#                   or a resolvable @playwright/test are absent; without it PDF export
#                   uses the legacy PDFBox text fallback.
#   ./scripts/oss-golden-stack.sh import <name> [--extra-plugin-root PATH] [--plugin-profile P|--plugin X]
#   ./scripts/oss-golden-stack.sh warm <name>          # re-run setup→auth→pre-warm (up does this)
#   ./scripts/oss-golden-stack.sh env  <name>          # print the Playwright env exports
#   ./scripts/oss-golden-stack.sh status <name>
#   ./scripts/oss-golden-stack.sh suspend <name>       # release capacity; retain DB/artifacts/evidence
#   ./scripts/oss-golden-stack.sh resume <name>        # reuse retained bytes; no build/seed/import
#   ./scripts/oss-golden-stack.sh down <name>          # stop backend+frontend (keep runtime/DB)
#   ./scripts/oss-golden-stack.sh verify-artifacts <name> # read-only live identity probes + manifest publication
#   ./scripts/oss-golden-stack.sh destroy <name>       # down + infra cleanup + runtime destroy
#
# Then run golden specs (the `up` banner prints this, `env` re-prints it):
#   cd web-admin && eval "$(../scripts/oss-golden-stack.sh env <name>)" \
#     && npx playwright test -c playwright.gt5.config.ts tests/e2e/designer/<spec>.spec.ts
#
set -euo pipefail

# ---- locate this checkout + the workspace root (dir holding dev.sh) ------------------
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"            # the auraboot checkout this script lives in
source "$SCRIPT_DIR/lib/web-admin-node-modules.sh"
source "$SCRIPT_DIR/lib/golden-new-database.sh"
source "$SCRIPT_DIR/lib/golden-plugin-development.sh"
source "$SCRIPT_DIR/lib/golden-runtime-identity.sh"
# CI uses sibling repositories; local worktrees usually find dev.sh above them.
WORKSPACE="${AURA_WORKSPACE_ROOT:-${AURA_CI_WORKSPACE_ROOT:-}}"
if [ -z "$WORKSPACE" ] && [ -f "$(dirname "$REPO_ROOT")/auraboot-workspace/dev.sh" ]; then
  WORKSPACE="$(dirname "$REPO_ROOT")/auraboot-workspace"
fi
[ -n "$WORKSPACE" ] || WORKSPACE="$REPO_ROOT"
while [ "$WORKSPACE" != "/" ] && [ ! -f "$WORKSPACE/dev.sh" ]; do WORKSPACE="$(dirname "$WORKSPACE")"; done
# Sibling-worktree case: `git worktree add` outside the workspace tree (e.g.
# /Users/.../auraboot-golden alongside /Users/.../auraboot) means dev.sh is NOT
# an ancestor. Fall back to the git main worktree (the canonical checkout): its
# parent holds dev.sh / the canonical `auraboot` checkout.
if [ ! -f "$WORKSPACE/dev.sh" ]; then
  main_wt="$(git -C "$REPO_ROOT" worktree list --porcelain 2>/dev/null | awk '/^worktree /{print $2; exit}')"
  if [ -n "$main_wt" ]; then
    cand="$(dirname "$main_wt")"
    [ -f "$cand/dev.sh" ] && WORKSPACE="$cand"
  fi
fi
[ -f "$WORKSPACE/dev.sh" ] || { echo "FATAL: cannot find workspace dev.sh for $REPO_ROOT"; exit 1; }
source "$SCRIPT_DIR/lib/workspace-control.sh"
aura_bind_workspace_control "$WORKSPACE" || exit 2
DEV="$WORKSPACE/aura"
[ -x "$DEV" ] || { echo "FATAL: canonical workspace aura CLI is missing" >&2; exit 1; }
WORKSPACE_STATE_DIR="${AURA_WORKSPACE_STATE_DIR:-$WORKSPACE/.workspace}"

ADMIN_EMAIL="admin@auraboot.com"
ADMIN_PASSWORD="Test2026x"

log() { printf '\033[36m[golden-stack]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[golden-stack] FATAL:\033[0m %s\n' "$*" >&2; exit 1; }

# ---- per-checkout stack lock -----------------------------------------------------------
# Gradle outputs are not safe to write concurrently on one checkout: a second build
# rewriting platform/build/libs while our backend boots replaces the jar inode under the
# running JVM, which then dies with ServiceLoader NoSuchFileException (observed
# 2026-09-14: a CI release suite built the same checkout during 'up'). 'up' holds this
# lock across build → backend health so golden-stack runs serialize per checkout. CI
# suites that don't take the lock are covered separately by spawning from a copied jar.
GOLDEN_STACK_LOCK_DIR=""
STACK_OPERATION_COMPLETE=0

golden_stack_lock_dir() {
  local key; key="$(printf '%s' "$REPO_ROOT" | cksum | cut -d' ' -f1)"
  printf '%s/aura-golden-stack-%s.lock' "${TMPDIR:-/tmp}" "$key"
}

release_stack_lock() {
  [ -n "$GOLDEN_STACK_LOCK_DIR" ] || return 0
  rm -rf "$GOLDEN_STACK_LOCK_DIR"
  GOLDEN_STACK_LOCK_DIR=""
}

acquire_stack_lock() {
  local lock_dir; lock_dir="$(golden_stack_lock_dir)"
  if ! mkdir "$lock_dir" 2>/dev/null; then
    local holder; holder="$(cat "$lock_dir/pid" 2>/dev/null || true)"
    if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then
      log "taking over stale golden-stack lock (holder pid $holder is gone)"
      rm -rf "$lock_dir"
      mkdir "$lock_dir" || die "cannot take over stale golden-stack lock $lock_dir"
    else
      die "another golden-stack operation is running on $REPO_ROOT (holder pid ${holder:-?}, lock $lock_dir)"
    fi
  fi
  printf '%s\n' "$$" >"$lock_dir/pid"
  GOLDEN_STACK_LOCK_DIR="$lock_dir"
  trap 'status=$?; release_stack_lock; if [ "$status" -eq 0 ] && [ "$STACK_OPERATION_COMPLETE" != 1 ]; then status=1; fi; exit "$status"' EXIT
}

state_dir() {
  local current="$WORKSPACE_STATE_DIR/runtimes/$1/oss-stack"
  local legacy="$WORKSPACE_STATE_DIR/golden/$1"
  [ ! -L "$current" ] && { [ ! -e "$current" ] || [ -d "$current" ]; } \
    || die "invalid stable stack state for $1"
  if [ -L "$legacy" ]; then
    [ "$(readlink "$legacy")" = "$current" ] || die "legacy state link belongs to another location; review required"
  fi
  if [ -d "$legacy" ] && [ ! -L "$legacy" ]; then
    [ ! -e "$current" ] || die "both legacy and current stack state exist for $1; review before starting"
    echo "$legacy"
  else
    echo "$current"
  fi
}

prepare_state_dir() {
  local name="$1" current="$WORKSPACE_STATE_DIR/runtimes/$1/oss-stack"
  local legacy="$WORKSPACE_STATE_DIR/golden/$1"
  # Caller has checked stopped processes and ensured the exact runtime identity.
  state_dir "$name" >/dev/null || return 1
  assert_stack_stopped "$name" || return 1
  python3 - "$legacy" "$current" <<'PYSTATE' || return 1
import os
import sys
legacy, current = sys.argv[1:]
if os.path.isdir(legacy) and not os.path.islink(legacy):
    if os.path.lexists(current):
        raise SystemExit('both legacy and current stack state exist; review required')
    os.makedirs(os.path.dirname(current), exist_ok=True)
    os.rename(legacy, current)
    # Preserve historical readers without creating another physical state copy.
    os.symlink(current, legacy)
else:
    os.makedirs(current, exist_ok=True)
PYSTATE
  echo "$current"
}

# Read a key from the runtime env file.
runtime_env() {
  local name="$1" key="$2" f="$WORKSPACE_STATE_DIR/env/$1.env"
  [ -f "$f" ] || die "runtime env not found: $f (run 'up' first / check the name)"
  grep -E "^${key}=" "$f" | head -1 | cut -d= -f2-
}

# Only this checkout's installation or a capsule issued for it may be reused.
ensure_web_admin_dependencies() {
  local name="$1" sd="$2" modules="$REPO_ROOT/web-admin/node_modules"
  web_admin_node_modules_matches_checkout "$modules" "$REPO_ROOT" && return 0
  # pnpm must not write through a linked workspace or virtual store.
  if [ -L "$REPO_ROOT/web-admin" ] || [ -L "$REPO_ROOT/node_modules" ] || [ -L "$REPO_ROOT/node_modules/.pnpm" ]; then
    die "refusing to install through a linked web-admin, node_modules or pnpm store"
  fi
  if [ -L "$modules" ]; then
    unlink "$modules" || die "cannot detach stale web-admin/node_modules link"
  elif [ -e "$modules" ]; then
    die "web-admin/node_modules failed validation; refusing to replace a real directory"
  fi
  log "    installing Web Admin dependencies in this checkout from the frozen lockfile"
  local npm_registry="${NPM_CONFIG_REGISTRY:-https://registry.npmmirror.com}"
  local pnpm_version="${AURA_PNPM_VERSION:-9.15.9}"
  COREPACK_NPM_REGISTRY="$npm_registry" COREPACK_DEFAULT_TO_LATEST=0 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    "$DEV" run "$name" --workdir "$REPO_ROOT/web-admin" -- \
      corepack install --global "pnpm@$pnpm_version" \
      >"$sd/logs/frontend-corepack.log" 2>&1 \
    || die "pnpm $pnpm_version bootstrap failed — see $sd/logs/frontend-corepack.log"
  CI=true NPM_CONFIG_REGISTRY="$npm_registry" \
    COREPACK_NPM_REGISTRY="$npm_registry" COREPACK_DEFAULT_TO_LATEST=0 \
    "$DEV" run "$name" --workdir "$REPO_ROOT/web-admin" -- \
      pnpm --filter 'auraboot-app...' install --frozen-lockfile --reporter=append-only \
      >"$sd/logs/frontend-dependencies.log" 2>&1 \
    || die "web-admin dependency install failed — see $sd/logs/frontend-dependencies.log"
  web_admin_node_modules_matches_checkout "$REPO_ROOT/web-admin/node_modules" "$REPO_ROOT" \
    || die "web-admin dependency install completed without usable runtime packages"
}

# Resolve backend packages from the requested import profile/explicit plugin list,
# build their PF4J jars from the explicitly configured roots, and stage them before
# the backend starts. A backend.jarPath declaration is the packaging denominator:
# pluginType can drift, but a declared runtime backend must never be silently skipped.
# Import-time handler validation is intentionally fail-closed: importing the DSL
# first and hot-loading a jar later leaves a backend package impossible to install.
stage_requested_backend_jars() {
  local sd="$1" runtime_name="$2" platform_runtime_jar="$3"; shift 3
  local backend_rows backend_specs=()
  backend_rows="$(node "$SCRIPT_DIR/dev/resolve-plugin-backends.mjs" \
    --repo-root "$REPO_ROOT" --format tsv "$@")" \
    || die "could not resolve requested plugin backends"

  local plugin_name plugin_dir backend_dir jar_path entry_class
  while IFS=$'\t' read -r plugin_name plugin_dir backend_dir jar_path entry_class; do
    [ -n "$plugin_name" ] && backend_specs+=("$plugin_name"$'\t'"$plugin_dir"$'\t'"$backend_dir"$'\t'"$jar_path"$'\t'"$entry_class")
  done <<< "$backend_rows"

  mkdir -p "$sd/pf4j-plugins"
  find "$sd/pf4j-plugins" -maxdepth 1 -type f -name '*.jar' -delete
  printf 'plugin\tplugin_dir\tsource_jar\tstaged_jar\tsha256\n' >"$sd/pf4j-staging.tsv"
  [ "${#backend_specs[@]}" -gt 0 ] || return 0

  log "4.5/9 build and stage ${#backend_specs[@]} PF4J backend jar(s) from explicit source roots"
  local maven_repo gradle_home
  maven_repo="$(runtime_env "$runtime_name" MAVEN_REPO_LOCAL)"
  gradle_home="$(runtime_env "$runtime_name" GRADLE_USER_HOME)"
  [ -n "$maven_repo" ] || die "runtime Maven repository is missing for $runtime_name"
  [ -n "$gradle_home" ] || die "runtime Gradle home is missing for $runtime_name"
  mkdir -p "$maven_repo" "$gradle_home"
  # Use the workspace managed Gradle entry instead of invoking the wrapper
  # directly. Besides preserving the runtime-local Maven/Gradle homes, this
  # seeds the runtime's shared wrapper distribution from the validated host
  # cache and injects the canonical China mirror init script. A direct wrapper
  # call here made fresh CI runtimes bypass both contracts and redownload the
  # Gradle distribution from services.gradle.org.
  "$DEV" gradle "$runtime_name" --project "$REPO_ROOT/platform" -- \
      --no-build-cache \
      :platform-plugin-api:publishToMavenLocal :publishToMavenLocal --console=plain \
      >"$sd/logs/platform-publications.log" 2>&1 \
    || die "platform-plugin-api/auraboot-core publish failed — see $sd/logs/platform-publications.log"

  # External hybrid plugins use artifact mode: they deliberately cannot resolve a moving
  # platform SNAPSHOT and require the immutable API jar produced by this exact Core checkout.
  # Passing the property to every plugin build is harmless for in-repo plugins and keeps one
  # build path for both repository layouts.
  local api_build="$REPO_ROOT/platform/platform-plugin-api/build" api_version
  # Read the publication produced above, never a stale jar left in build/libs.
  api_version="$(sed -n 's|^  <version>\([A-Za-z0-9._+-]*\)</version>$|\1|p' \
    "$api_build/publications/mavenJava/pom-default.xml")"
  [[ "$api_version" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]*$ ]] || die "invalid platform-plugin-api publication version"
  local platform_plugin_api_jar="$api_build/libs/platform-plugin-api-$api_version.jar"
  [ -f "$platform_plugin_api_jar" ] \
    || die "platform-plugin-api jar missing after publication build: $platform_plugin_api_jar"

  if [ "${incremental:-0}" = 1 ]; then
    golden_build_plugin_groups "${backend_specs[@]}" || die "incremental plugin build failed; see $sd/logs/plugin-groups.log"
  fi
  local spec staged_path jar_hash jar_entry_class entry_class_path
  for spec in "${backend_specs[@]}"; do
    IFS=$'\t' read -r plugin_name plugin_dir backend_dir jar_path entry_class <<< "$spec"
    [ -d "$backend_dir" ] || die "plugin backend missing for $plugin_name: $backend_dir"
    if [ "${incremental:-0}" != 1 ]; then
      "$DEV" gradle "$runtime_name" --project "$backend_dir" \
        --wrapper "$REPO_ROOT/platform/gradlew" -- clean jar \
        "-PplatformPluginApiJar=$platform_plugin_api_jar" \
        "-PplatformRuntimeJar=$platform_runtime_jar" --console=plain \
        >"$sd/logs/${plugin_name}-jar.log" 2>&1 \
        || die "plugin backend jar build failed for $plugin_name — see $sd/logs/${plugin_name}-jar.log"
    fi
    [ -f "$jar_path" ] || die "plugin backend jar missing after build for $plugin_name: $jar_path"
    # JAR manifests fold physical lines after 72 bytes. Reassemble continuation
    # lines before comparing a long fully-qualified Plugin-Class value.
    jar_entry_class="$(unzip -p "$jar_path" META-INF/MANIFEST.MF 2>/dev/null \
      | tr -d '\r' \
      | awk '
          /^Plugin-Class:[[:space:]]*/ {
            sub(/^Plugin-Class:[[:space:]]*/, "")
            value = $0
            collecting = 1
            next
          }
          collecting && /^ / {
            sub(/^ /, "")
            value = value $0
            next
          }
          collecting {
            print value
            collecting = 0
            exit
          }
          END {
            if (collecting) print value
          }
        ')"
    [ "$jar_entry_class" = "$entry_class" ] \
      || die "plugin backend entryClass mismatch for $plugin_name: declared=$entry_class jar=${jar_entry_class:-missing}"
    entry_class_path="$(printf '%s' "$entry_class" | tr '.' '/').class"
    jar tf "$jar_path" | grep -Fxq "$entry_class_path" \
      || die "plugin backend entryClass is missing from jar for $plugin_name: $entry_class_path"
    staged_path="$sd/pf4j-plugins/$(basename "$jar_path")"
    [ ! -e "$staged_path" ] || die "duplicate staged PF4J jar name: $staged_path"
    cp "$jar_path" "$staged_path"
    jar_hash="$(shasum -a 256 "$jar_path" | awk '{print $1}')"
    [ "$jar_hash" = "$(shasum -a 256 "$staged_path" | awk '{print $1}')" ] \
      || die "staged PF4J jar hash mismatch for $plugin_name"
    printf '%s\t%s\t%s\t%s\t%s\n' \
      "$plugin_name" "$plugin_dir" "$jar_path" "$staged_path" "$jar_hash" \
      >>"$sd/pf4j-staging.tsv"
    log "    staged $plugin_name (${jar_hash:0:12})"
  done
  log "    PF4J staging receipt: $sd/pf4j-staging.tsv"
}

poll_http() {  # poll_http <url> <pattern> <timeout-s> <label>
  local url="$1" pat="$2" timeout="$3" label="$4" i=0
  while [ "$i" -lt "$timeout" ]; do
    if curl --noproxy '*' -s -m 3 "$url" 2>/dev/null | grep -q "$pat"; then return 0; fi
    i=$((i+3)); sleep 3
  done
  return 1
}

# Poll until the URL returns ANY HTTP status (i.e. the listener accepts and
# responds) — used for Vite, where a 302 → /login has an empty body that a
# body-grep poll would never match (it would silently wait the full timeout).
poll_http_up() {  # poll_http_up <url> <timeout-s>
  local url="$1" timeout="$2" i=0 code
  while [ "$i" -lt "$timeout" ]; do
    code="$(curl --noproxy '*' -s -m 3 -o /dev/null -w '%{http_code}' "$url" 2>/dev/null || true)"
    case "$code" in ""|000) ;; *) return 0;; esac
    i=$((i+3)); sleep 3
  done
  return 1
}

spawn_detached() {  # spawn_detached <pid-file> <work-dir> <log-file> <cmd> [args...]
  local pid_file="$1" work_dir="$2" log_file="$3"; shift 3
  if [ "${pid_file##*/}" = frontend.pid ]; then
    [ "${1:-}" = env ] || die "frontend launch requires explicit runtime environment"
    shift
    local frontend_env=() frontend_name="" assignment
    while [ $# -gt 0 ] && [[ "$1" = *=* ]]; do
      assignment="$1"; shift
      frontend_env+=("$assignment")
      case "$assignment" in AURA_RUNTIME_NAME=*) frontend_name="${assignment#*=}";; esac
    done
    [ -n "$frontend_name" ] && [ $# -gt 0 ] || die "frontend launch identity missing"
    set -- env "${frontend_env[@]}" node "$SCRIPT_DIR/lib/golden-frontend-supervisor.mjs" \
      "$frontend_name" "$REPO_ROOT" "$DEV" -- "$@"
  fi
  local py; py="$(command -v python3 2>/dev/null || true)"
  if [ -n "$py" ]; then
    "$py" - "$pid_file" "$work_dir" "$log_file" "$@" <<'PY'
import os
import sys

pid_file, work_dir, log_file, *cmd = sys.argv[1:]
pid = os.fork()
if pid:
    with open(pid_file, "w", encoding="utf-8") as fh:
        fh.write(f"{pid}\n")
    os._exit(0)

os.setsid()
os.chdir(work_dir)

devnull = os.open(os.devnull, os.O_RDONLY)
os.dup2(devnull, 0)
if devnull > 2:
    os.close(devnull)

log_fd = os.open(log_file, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o644)
os.dup2(log_fd, 1)
os.dup2(log_fd, 2)
if log_fd > 2:
    os.close(log_fd)

os.execvp(cmd[0], cmd)
PY
  else
    ( cd "$work_dir" && nohup "$@" >"$log_file" 2>&1 & echo $! >"$pid_file" )
  fi
}

# ---- up ------------------------------------------------------------------------------
cmd_up() {
  local name="$1"; shift
  local requested_args=("$@") source_specs=("core=$REPO_ROOT")
  local workspace_source_root="" report_renderer=0 renderer_env_args=()
  local slot="" ttl="6h" runtime_mode="development" system_mode="single" agent_mode="with-agent" frontend=1 warm=1 fresh_db=0 require_new_db=0
  local incremental=0 import_only=()
  local delivery_demo=0 plugin_profile="" import_plugins=() extra_plugin_roots=() product_migration_roots=()
  local parallel_reason="" redis_host="127.0.0.1" redis_port="6379" isolated_redis_port="" web_mode="development"
  local extra_root migration_root plugin_item
  while [ $# -gt 0 ]; do case "$1" in
    --slot) slot="$2"; shift 2;;
    --ttl) ttl="$2"; shift 2;;
    --runtime-mode) runtime_mode="$2"; shift 2;;
    --parallel-reason) parallel_reason="$2"; shift 2;;
    --source) source_specs+=("${2:?--source requires key=path}"); shift 2;;
    --workspace-source-root)
      [ $# -ge 2 ] || die "--workspace-source-root requires a path"
      workspace_source_root="$2"
      shift 2
      ;;
    --workspace-source-root=*)
      workspace_source_root="${1#--workspace-source-root=}"
      [ -n "$workspace_source_root" ] || die "--workspace-source-root requires a path"
      shift
      ;;
    --report-renderer)
      report_renderer=1
      shift
      ;;
    --agent-mode) agent_mode="${2:-}"; [ $# -ge 2 ] || die "--agent-mode requires a value"; shift 2;;
    --system-mode) system_mode="${2:-}"; [ $# -ge 2 ] || die "--system-mode requires a value"; shift 2;;
    --web-mode) web_mode="$2"; shift 2;;
    --no-frontend) frontend=0; shift;;
    --no-warm) warm=0; shift;;
    --no-redis) redis_host=""; shift;;
    --isolated-redis-port) isolated_redis_port="${2:?--isolated-redis-port requires a port}"; shift 2;;
    --fresh-db) fresh_db=1; shift;;
    --project-delivery-demo) delivery_demo=1; shift;;
    --require-new-db) require_new_db=1; shift;;
    --product-migration-root)
      [ -d "$2" ] || die "product migration root does not exist: $2"
      product_migration_roots+=("$(cd "$2" && pwd)")
      shift 2
      ;;
    --product-migration-root=*)
      migration_root="${1#--product-migration-root=}"
      [ -d "$migration_root" ] || die "product migration root does not exist: $migration_root"
      product_migration_roots+=("$(cd "$migration_root" && pwd)")
      shift
      ;;
    --extra-plugin-root)
      [ -d "$2" ] || die "extra plugin root does not exist: $2"
      extra_plugin_roots+=("$(cd "$2" && pwd)")
      shift 2
      ;;
    --extra-plugin-root=*)
      extra_root="${1#--extra-plugin-root=}"
      [ -d "$extra_root" ] || die "extra plugin root does not exist: $extra_root"
      extra_plugin_roots+=("$(cd "$extra_root" && pwd)")
      shift
      ;;
    --incremental) incremental=1; shift;;
    --import-only)
      [ $# -ge 2 ] || die "--import-only requires a plugin name"
      import_only+=("$2"); shift 2;;
    --plugin-profile) plugin_profile="$2"; shift 2;;
    --plugin) import_plugins+=("$2"); shift 2;;
    --plugins)
      IFS=',' read -r -a plugin_items <<< "$2"
      for plugin_item in "${plugin_items[@]}"; do
        [ -n "$plugin_item" ] && import_plugins+=("$plugin_item")
      done
      shift 2
      ;;
    *) die "unknown arg: $1";;
  esac; done
  if [ "$incremental" = 1 ] || [ "${#import_only[@]}" -gt 0 ]; then
    [ "$runtime_mode" = development ] && [ "$delivery_demo" = 0 ] || die "partial builds/imports are development-only"
  fi
  if [ "${#import_only[@]}" -gt 0 ]; then
    [ "$fresh_db$require_new_db" = 00 ] && [ -z "$plugin_profile" ] && [ "${#import_plugins[@]}" -gt 0 ] \
      || die "--import-only requires explicit plugins and a retained database"
    golden_validate_import_selection || die "invalid --import-only selection"
  fi
  case "$agent_mode" in with-agent|base) ;; *) die "invalid --agent-mode (expected with-agent or base)";; esac
  case "$web_mode" in development|production) ;; *) die "invalid --web-mode";; esac
  if [ "$web_mode" = production ]; then
    [ -n "${SESSION_SECRET_FILE:-}" ] && [ -r "$SESSION_SECRET_FILE" ] || die "production requires explicit SESSION_SECRET_FILE"
  fi
  [ -n "$slot" ] || die "--slot N is required for 'up' (pick a free slot: $DEV runtime list)"
  if [ "$delivery_demo" = 1 ]; then
    [ "$require_new_db" = 1 ] && [ "$warm" = 0 ] && [ -z "$plugin_profile" ] && [ "${#import_plugins[@]}" = 0 ] \
      || die "--project-delivery-demo requires --require-new-db --no-warm and no additional plugin imports"
  fi
  [ "$fresh_db$require_new_db" != "11" ] || die "--fresh-db and --require-new-db are mutually exclusive"
  if [ -n "$isolated_redis_port" ]; then
    [ -n "$redis_host" ] || die "--isolated-redis-port conflicts with --no-redis"
    redis_port="$(node "$SCRIPT_DIR/lib/golden-private-redis.mjs" validate-port "$isolated_redis_port")" \
      || die "invalid isolated Redis port"
  fi
  [ "${#product_migration_roots[@]}" -eq 0 ] || [ "$fresh_db" = "1" ] || [ "$require_new_db" = "1" ] \
    || die "--product-migration-root requires a fresh database flag so product SQL is never replayed onto an unknown database"
  case "$runtime_mode" in
    development|verification|control|performance) ;;
    *) die "--runtime-mode must be development|verification|control|performance" ;;
  esac
  case "$system_mode" in
    single|multi|hybrid) ;;
    *) die "--system-mode must be single|multi|hybrid" ;;
  esac
  if [ -n "$workspace_source_root" ]; then
    workspace_source_root="$(golden_workspace_dependency_root "$workspace_source_root" "$WORKSPACE")" \
      || die "frozen workspace dependency checkout rejected (see diagnostic above)"
    source_specs+=("workspace=$workspace_source_root")
  fi
  # Toolchain preflight: the backend is launched with bare `java` from this PATH. A broken
  # shim (e.g. a removed version manager) otherwise kills the JVM instantly and surfaces as
  # a confusing launch registration failure after a successful build.
  if ! java_probe="$(bash -c 'command -v java >/dev/null 2>&1 && java -version' 2>&1)"; then
    die "java toolchain is not usable from this PATH:
$java_probe
Repair the shell environment (e.g. export PATH=\"\$JAVA_HOME/bin:\$PATH\") and retry."
  fi

  local sd; sd="$(state_dir "$name")" || return 1
  node "$SCRIPT_DIR/lib/oss-stack-lifecycle.mjs" validate "$name" "$REPO_ROOT" "$sd" "${requested_args[@]}" \
    || die "explicit plugin source ownership validation failed"
  # Refuse to overwrite a running jar or reset a database served by a live stack.
  assert_stack_stopped "$name"


  acquire_stack_lock

  log "1/9 allocate runtime '$name' (slot $slot) + ensure infra"
  local allocation_args=(--slot "$slot" --purpose "OSS host-first golden stack" --ttl "$ttl" --source-root "$REPO_ROOT" --mode "$runtime_mode")
  [ -z "$parallel_reason" ] || allocation_args+=(--parallel-reason "$parallel_reason")
  AURA_RUNTIME_AUTO_GC_BEFORE_ALLOCATE=false "$DEV" runtime ensure auraboot "$name" "${allocation_args[@]}" >/dev/null
  sd="$(prepare_state_dir "$name")" || die "cannot prepare stable stack state"
  if [ "$web_mode" = production ]; then
    printf '%s\n' "$SESSION_SECRET_FILE" >"$sd/session-secret.path"
  fi
  local evidence_root
  evidence_root="$("$DEV" runtime evidence begin "$name" --purpose "OSS golden stack rebuild")" \
    || die "cannot create a separate evidence round"
  mkdir -p "$evidence_root/logs"
  ln -sfn "$evidence_root/logs" "$sd/logs"
  printf '%s\n' "$evidence_root" >"$sd/evidence-root"
  # Keep historical callers' log paths usable without keeping another copy of current logs.
  python3 - "$sd" "$evidence_root" <<'PYLOG'
import os
import shutil
import sys
sd, evidence = sys.argv[1:]
for name in ("backend.log", "frontend.log", "bootjar.log", "import.log", "warm.log"):
    old = os.path.join(sd, name)
    if os.path.lexists(old):
        if os.path.islink(old):
            os.unlink(old)
        else:
            archive = os.path.join(evidence, "legacy-logs")
            os.makedirs(archive, exist_ok=True)
            shutil.move(old, os.path.join(archive, name))
    os.symlink(os.path.join("logs", name), old)
PYLOG

  if [ "$report_renderer" = "1" ]; then
    ensure_web_admin_dependencies "$name" "$sd"
    web_admin_report_renderer_receipt "$REPO_ROOT/web-admin" >"$sd/report-renderer.env" \
      || die "report renderer requirements not met (see diagnostic above)"
    while IFS= read -r line; do renderer_env_args+=("$line"); done <"$sd/report-renderer.env"
    log "    WYSIWYG report renderer wired (${#renderer_env_args[@]} env keys; receipt $sd/report-renderer.env)"
  fi

  local binding_args=(runtime lifecycle bind "$name" --handler "$SCRIPT_DIR/oss-golden-lifecycle.sh")
  local source_spec
  for source_spec in "${source_specs[@]}"; do binding_args+=(--source "$source_spec"); done
  "$DEV" "${binding_args[@]}" >/dev/null || die "immutable runtime sources could not be bound"

  local server_port vite_port bff_port pg_db redis_db pg_host pg_port pg_user pg_pass
  server_port="$(runtime_env "$name" SERVER_PORT)"
  vite_port="$(runtime_env "$name" VITE_PORT)"
  bff_port="$(runtime_env "$name" BFF_PORT)"
  pg_db="$(runtime_env "$name" POSTGRES_DB)"
  redis_db="$(runtime_env "$name" REDIS_DATABASE)"
  pg_host="$(runtime_env "$name" POSTGRES_HOST)"; pg_host="${pg_host:-127.0.0.1}"
  pg_port="$(runtime_env "$name" POSTGRES_PORT)"; pg_port="${pg_port:-5432}"
  pg_user="$(runtime_env "$name" POSTGRES_USER)"; pg_user="${pg_user:-auraboot}"
  pg_pass="$(runtime_env "$name" POSTGRES_PASSWORD)"; pg_pass="${pg_pass:-auraboot}"
  if [ "$require_new_db" = "1" ]; then
    [ "$fresh_db" = 0 ] || die "--require-new-db cannot be combined with --fresh-db"
    [[ "$pg_db" =~ ^[a-z][a-z0-9_]*$ ]] || die "invalid database name"
    golden_create_new_database "$pg_host" "$pg_port" "$pg_user" "$pg_pass" "$pg_db" \
      || die "database freshness could not be established; allocation retained, infra untouched"
  fi
  if [ -n "$isolated_redis_port" ]; then
    local redis_reset=0
    [ "$fresh_db$require_new_db" = "00" ] || redis_reset=1
    node "$SCRIPT_DIR/lib/golden-private-redis.mjs" start "$name" "$REPO_ROOT" "$DEV" "$redis_port" "$redis_reset" \
      || die "owned private Redis startup failed"
  fi
  "$DEV" infra ensure "$name" --yes >/dev/null
  log "    backend=$server_port vite=$vite_port bff=$bff_port db=$pg_db redis-db=$redis_db"
  # Persist PG coordinates so 'env' can export PG* for the Playwright setup
  # project (00-bootstrap verifies the isolated DB via node-postgres / PG* vars).
  printf '%s\n' "$pg_host $pg_port $pg_user $pg_db $pg_pass" >"$sd/pgenv"

  log "2/9 apply schema to $pg_db"
  # `dev.sh infra ensure` reuses an existing database for the slot, which may have been
  # created by an older checkout. The bring-up file is db/snapshots/schema-current.sql — the
  # Flyway-generated snapshot (a pg_dump, plain CREATE TABLE). It can only be loaded onto a
  # fresh database; it cannot back-fill columns onto an existing one. So a reused database that
  # predates the current snapshot is missing columns and the stack dies much later with an
  # unrelated-looking error (2026-07-13: ab_named_query.resource_code missing → plugin import
  # failed with `25P02 current transaction is aborted` pointing at a COUNT(*) on another table).
  if [ "$fresh_db" = "1" ]; then
    log "    --fresh-db: dropping and recreating $pg_db"
    PGPASSWORD=auraboot psql -h 127.0.0.1 -p 5432 -U auraboot -d postgres -q \
      -c "DROP DATABASE IF EXISTS $pg_db WITH (FORCE)" -c "CREATE DATABASE $pg_db" \
      || die "could not recreate $pg_db"
    # An explicitly recreated database invalidates its former administrator session.
    rm -f "$sd/admin-session.json"
  elif [ "$(PGPASSWORD=auraboot psql -h 127.0.0.1 -p 5432 -U auraboot -d "$pg_db" -tAc \
            "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'" \
            2>/dev/null || echo 0)" = "0" ]; then
    # An empty database is the one case the drift check cannot speak to. It
    # answers "is anything missing from the tables you have", and a database
    # with no tables has nothing missing — so it reports no drift, and the
    # branch below would skip the apply and leave the schema unbuilt. The
    # backend then dies on `relation "ab_scheduled_task" does not exist`,
    # which reads like a migration problem and is not one.
    #
    # This is the path every gate runner takes: `destroy` then `up` is the
    # documented way to guarantee a fresh database, and it lands here every
    # single run.
    log "    $pg_db has no tables yet — applying snapshot"
  elif ! PG_HOST=127.0.0.1 PG_PORT=5432 PG_USER=auraboot PG_PASSWORD=auraboot \
       "$REPO_ROOT/scripts/db/check-db-matches-snapshot.sh" "$pg_db" --quiet; then
    die "database '$pg_db' predates the current snapshot (see the missing columns above).
     The snapshot is a pg_dump and cannot back-fill an existing database. Either:
       $0 destroy $name          # then 'up' again on a clean database
       $0 up $name --slot $slot --fresh-db   # drop + recreate the database in place"
  else
    # The drift check just established that this database matches the snapshot, so
    # replaying it would do no work — and cannot succeed anyway: the snapshot is a
    # pg_dump of plain CREATE TABLE statements (no IF NOT EXISTS), so a second apply
    # always dies on the first table that already exists. Reuse the database as-is.
    log "    database already matches the snapshot — skipping replay"
    skip_schema=1
  fi

  if [ "${skip_schema:-0}" != "1" ]; then
    PGPASSWORD=auraboot psql -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5432 -U auraboot -d "$pg_db" \
      -q -f "$REPO_ROOT/platform/src/main/resources/db/snapshots/schema-current.sql" >"$sd/logs/schema-apply.log" 2>&1 \
      || { tail -5 "$sd/logs/schema-apply.log" >&2; die "schema apply failed — see $sd/logs/schema-apply.log"; }
  fi

  if [ "${#product_migration_roots[@]}" -gt 0 ]; then
    log "2.5/9 apply product-owned migrations"
    : >"$sd/logs/product-migrations.log"
    printf 'root\tfile\tsha256\n' >"$sd/product-migrations.tsv"
    local product_root migration_file migration_count=0 migration_hash
    for product_root in "${product_migration_roots[@]}"; do
      while IFS= read -r migration_file; do
        [ -n "$migration_file" ] || continue
        migration_count=$((migration_count + 1))
        migration_hash="$(shasum -a 256 "$migration_file" | awk '{print $1}')"
        printf '%s\t%s\t%s\n' "$product_root" "$migration_file" "$migration_hash" \
          >>"$sd/product-migrations.tsv"
        PGPASSWORD="$pg_pass" psql -v ON_ERROR_STOP=1 \
          -h "$pg_host" -p "$pg_port" -U "$pg_user" -d "$pg_db" -f "$migration_file" \
          >>"$sd/logs/product-migrations.log" 2>&1 \
          || { tail -20 "$sd/logs/product-migrations.log" >&2; die "product migration failed: $migration_file"; }
      done < <(find "$product_root" -maxdepth 1 -type f -name 'V*.sql' -print | LC_ALL=C sort)
    done
    [ "$migration_count" -gt 0 ] || die "product migration roots contain no V*.sql files"
    log "    applied $migration_count product migration(s); receipt: $sd/product-migrations.tsv"
  fi

  log "3/9 verify this source's Gradle wrapper (managed CLI provisions its jar)"
  [ -x "$REPO_ROOT/platform/gradlew" ] || die "source Gradle wrapper is missing or not executable"

  local assembly_task=":bootJar" assembly_suffix="" version
  version="$(tr -d '\r\n' < "$REPO_ROOT/VERSION")"
  if [ "$agent_mode" = base ]; then
    assembly_task=":platform-app:bootJarBase"
    assembly_suffix="-base"
  fi
  log "4/9 build $agent_mode backend (runtime-owned Gradle cache; --no-daemon)"
  # --no-build-cache: a golden stack must produce a correct, reproducible jar. The
  # shared local Gradle build cache can hand a fresh worktree a corrupt :compileJava
  # entry (observed 2026-07-23: MqProvider.class/MqMessageHandler.class missing from
  # the cached output → platform-mq-kafka fails to resolve them, masked by UP-TO-DATE),
  # so bypass it here rather than trust a cross-worktree cache for a release build.
  "$DEV" gradle "$name" --project "$REPO_ROOT/platform" -- --no-daemon --no-build-cache "$assembly_task" -x test --console=plain >"$sd/logs/bootjar.log" 2>&1 \
    || die "bootJar build failed — see $sd/logs/bootjar.log"
  local jar="$REPO_ROOT/platform/platform-app/build/libs/AuraBoot-${version}${assembly_suffix}-boot.jar"
  [ -f "$jar" ] || die "selected $agent_mode boot jar not found after build: $jar"
  local run_jar runtime_token
  run_jar="$(golden_runtime_stage_backend "$name" "$jar" core)" \
    || die "backend artifact registration failed"
  runtime_token="$("$DEV" runtime process token "$name")" \
    || die "runtime ownership token could not be obtained"

  local staging_args=(--profile "${plugin_profile:-none}")
  if [ "${#extra_plugin_roots[@]}" -gt 0 ]; then
    for extra_root in "${extra_plugin_roots[@]}"; do
      staging_args+=(--extra-plugin-root "$extra_root")
    done
  fi
  if [ "${#import_plugins[@]}" -gt 0 ]; then
    for plugin_item in "${import_plugins[@]}"; do
      staging_args+=(--plugin "$plugin_item")
    done
  fi
  stage_requested_backend_jars "$sd" "$name" "$jar" "${staging_args[@]}"

  # Bound backend logs independently of runtime lifetime; old rounds remain in evidence.
  cat >"$sd/backend-logback.xml" <<'XML'
<configuration>
  <include resource="org/springframework/boot/logging/logback/defaults.xml"/>
  <springProperty scope="context" name="BACKEND_LOG" source="logging.file.name"/>
  <appender name="FILE" class="ch.qos.logback.core.rolling.RollingFileAppender">
    <file>${BACKEND_LOG}</file>
    <encoder><pattern>${FILE_LOG_PATTERN}</pattern></encoder>
    <rollingPolicy class="ch.qos.logback.core.rolling.SizeAndTimeBasedRollingPolicy">
      <fileNamePattern>${BACKEND_LOG}.%d{yyyy-MM-dd}.%i.gz</fileNamePattern>
      <maxFileSize>10MB</maxFileSize><maxHistory>3</maxHistory><totalSizeCap>30MB</totalSizeCap>
    </rollingPolicy>
  </appender>
  <root level="INFO"><appender-ref ref="FILE"/></root>
</configuration>
XML
  if [ "$delivery_demo" = 1 ]; then
    node --input-type=module - "$SCRIPT_DIR/lib/golden-resume-state.mjs" "$sd" <<'JS'
import { pathToFileURL } from 'node:url';
const { demoKeyDigest } = await import(pathToFileURL(process.argv[2]));
demoKeyDigest(process.argv[3], true);
JS
  fi
  log "5/9 start backend (java -jar) on $server_port"
  local storage_action=prepare
  if [ "$require_new_db" = 1 ]; then storage_action=prepare-new; fi
  node "$SCRIPT_DIR/lib/golden-file-storage.mjs" "$storage_action" "$name" "$REPO_ROOT" "$DEV" >/dev/null \
    || die "cannot retain runtime file storage"
  mkdir -p "$sd/pf4j-plugins"
  # MANAGEMENT_HEALTH_RELIABLEINTEGRATION_ENABLED: the reliable-integration outbox
  # indicator (expired leases / open DLQ / backlog older than 300s) reflects business
  # data produced by whatever the stack is being used to test. One backoff-storm event
  # holds the aggregate health at 503 for minutes while db/redis/disk are all healthy
  # (observed 2026-10-28: slot69 goal14 flipped DOWN mid-run and masked the real stack
  # state all night). A golden stack's health gate must answer "is this stack serving",
  # so the business backlog signal is disabled here exactly like MANAGEMENT_HEALTH_DB_ENABLED.
  local demo_config=()
  if [ -f "$sd/demo-encryption.properties" ]; then
    demo_config=("-Dspring.config.additional-location=file:$sd/demo-encryption.properties")
  fi
  spawn_detached "$sd/backend.pid" "$REPO_ROOT/platform" "$sd/logs/backend-console.log" \
    env AURA_FILE_STORAGE_PATH="$sd/file-storage" MANAGEMENT_HEALTH_DB_ENABLED=false MANAGEMENT_HEALTH_RELIABLEINTEGRATION_ENABLED=false AURA_RUNTIME_NAME="$name" AURA_RUNTIME_OWNERSHIP_TOKEN="$runtime_token" LOGGING_CONFIG="file:$sd/backend-logback.xml" LOGGING_FILE_NAME="$sd/logs/backend.log" SERVER_PORT="$server_port" SERVER_ADDRESS=127.0.0.1 \
      SPRING_DATASOURCE_URL="jdbc:postgresql://127.0.0.1:5432/${pg_db}?charSet=UTF8" \
      SPRING_DATASOURCE_USERNAME=auraboot SPRING_DATASOURCE_PASSWORD=auraboot \
      SPRING_DATA_REDIS_HOST="$redis_host" SPRING_DATA_REDIS_PORT="$redis_port" SPRING_DATA_REDIS_DATABASE="$redis_db" \
      SPRING_KAFKA_BOOTSTRAP_SERVERS=127.0.0.1:9092 \
      AURA_PLUGINS_DIR="$sd/pf4j-plugins" \
      LOGGING_LEVEL_COM_AURABOOT_FRAMEWORK_META_MAPPER="${AURA_GOLDEN_MAPPER_LOG_LEVEL:-INFO}" \
      LOGGING_LEVEL_COM_AURABOOT_FRAMEWORK_PERMISSION_MAPPER="${AURA_GOLDEN_MAPPER_LOG_LEVEL:-INFO}" \
      LOGGING_LEVEL_COM_AURABOOT_FRAMEWORK_TENANT_MAPPER="${AURA_GOLDEN_MAPPER_LOG_LEVEL:-INFO}" \
      LOGGING_LEVEL_COM_AURABOOT_FRAMEWORK_VIEW_MAPPER="${AURA_GOLDEN_MAPPER_LOG_LEVEL:-INFO}" \
      LOGGING_LEVEL_COM_AURABOOT_FRAMEWORK_USER_MAPPER="${AURA_GOLDEN_MAPPER_LOG_LEVEL:-INFO}" \
      LOGGING_LEVEL_COM_AURABOOT_FRAMEWORK_OBSERVABILITY_MAPPER="${AURA_GOLDEN_MAPPER_LOG_LEVEL:-INFO}" \
      AURA_BUILTIN_PLUGINS_DIR="$REPO_ROOT/plugins" \
      AGENT_LLM_STUB_MODE="${AGENT_LLM_STUB_MODE:-true}" \
      ${renderer_env_args[@]+"${renderer_env_args[@]}"} \
      java ${demo_config[@]+"${demo_config[@]}"} -jar "$run_jar"
  node "$SCRIPT_DIR/lib/golden-process-stop.mjs" register-backend "$name" "$REPO_ROOT" "$DEV" "$(cat "$sd/backend.pid")" \
    || die "backend launch process registration failed"
  echo "$server_port $vite_port $bff_port" >"$sd/ports"
  poll_http "http://127.0.0.1:$server_port/actuator/health" '"status":"UP"' 150 backend \
    || die "backend did not become healthy — see $sd/logs/backend.log"
  # Port-ownership guard (2026-07-20): a FOREIGN listener on the slot port
  # (e.g. an enterprise stack whose range overlaps) answers the health poll
  # and everything downstream silently runs against the wrong stack
  # (bootstrap skipped, login 401). Health UP is not ownership — verify the
  # listener is OUR spawned pid before proceeding.
  own_pid="$(cat "$sd/backend.pid")"
  if ! lsof -ti ":$server_port" 2>/dev/null | grep -qx "$own_pid"; then
    die "port $server_port is served by a foreign process ($(lsof -ti ":$server_port" 2>/dev/null | head -1)), not our backend pid $own_pid — pick another slot; see $sd/logs/backend.log"
  fi
  golden_runtime_register_listener "$name" backend "$server_port" "$own_pid" "$REPO_ROOT/platform" "$runtime_token" \
    || die "backend listener registration failed"
  log "    backend UP (pid $own_pid, port ownership verified)"

  log "6/9 bootstrap (minimal admin + tenant; idempotent)"
  local bootstrap_status
  bootstrap_status="$(curl --noproxy '*' -fsS -m 10 "http://127.0.0.1:$server_port/api/bootstrap/status")" \
    || die "cannot read bootstrap status"
  if printf '%s' "$bootstrap_status" | grep -q '"initialized":true'; then
    local existing_mode
    existing_mode="$(printf '%s' "$bootstrap_status" | node -e 'const fs=require("node:fs"); const value=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(String((value.data ?? value).mode ?? ""));')" \
      || die "invalid bootstrap status"
    [ "$existing_mode" = "$system_mode" ] \
      || die "initialized database mode is '$existing_mode', requested '$system_mode'; retained data was not converted"
  else
    curl --noproxy '*' -s -m 60 -X POST "http://127.0.0.1:$server_port/api/bootstrap/setup" -H 'Content-Type: application/json' \
      -d "{\"companyName\":\"AuraBoot Dev\",\"adminEmail\":\"$ADMIN_EMAIL\",\"adminPassword\":\"$ADMIN_PASSWORD\",\"adminDisplayName\":\"Admin\",\"systemMode\":\"$system_mode\",\"seedDemoData\":false}" \
      | grep -q '"success":true' || die "bootstrap failed"
  fi
  curl --noproxy '*' -s -m 15 -X POST "http://127.0.0.1:$server_port/api/auth/login" -H 'Content-Type: application/json' \
    -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}" | grep -q '"jwt"' \
    || die "login round-trip failed after bootstrap"
  log "    bootstrap OK (admin credential=SET)"

  if [ "$delivery_demo" = 1 ]; then
    # Managed runs need the canonical activation and PF4J import receipts.
    cmd_import "$name" --plugin-profile none --plugins core-meta,platform-admin,page-manager,org-management,project-management,customer-delivery-extension,showcase,core-decisionops,component-atlas
    DELIVERY_BACKEND_URL="http://127.0.0.1:$server_port" FRONTEND_BASE_URL="http://127.0.0.1:$vite_port" \
      ADMIN_EMAIL="$ADMIN_EMAIL" ADMIN_PASSWORD="$ADMIN_PASSWORD" DELIVERY_NEW_LOCAL_HOME=1 \
      DELIVERY_EVIDENCE_ROOT="$sd/logs/project-delivery" \
      python3 "$REPO_ROOT/plugins/project-management/scripts/seed-delivery.py" >"$sd/logs/delivery.log" 2>&1 \
      || die "project delivery setup failed; see $sd/logs/delivery.log"
  elif [ -n "$plugin_profile" ] || [ "${#import_plugins[@]}" -gt 0 ]; then
    # Keep staging independent of the metadata selection. Never reduce a new DB import.
    if [ "${#import_only[@]}" -gt 0 ] && [ "${skip_schema:-0}" = 1 ]; then
      import_plugins=("${import_only[@]}")
    fi
    local import_args=(--plugin-profile "${plugin_profile:-none}")
    if [ "${#extra_plugin_roots[@]}" -gt 0 ]; then
      for extra_root in "${extra_plugin_roots[@]}"; do
        import_args+=(--extra-plugin-root "$extra_root")
      done
    fi
    if [ "${#import_plugins[@]}" -gt 0 ]; then
      for plugin_item in "${import_plugins[@]}"; do
        import_args+=(--plugin "$plugin_item")
      done
    fi
    cmd_import "$name" "${import_args[@]}"
  fi

  # Explicit initialization, matching oss-reset-and-init; never seed on application startup.
  if [ "$agent_mode" = "with-agent" ]; then
    PGPASSWORD="$pg_pass" psql -v ON_ERROR_STOP=1 \
      -h "$pg_host" -p "$pg_port" -U "$pg_user" -d "$pg_db" \
      -q -f "$SCRIPT_DIR/seed-form-fill-skill.sql" >"$sd/logs/form-fill-skill-init.log" 2>&1 \
      || die "form fill skill initialization failed — see $sd/logs/form-fill-skill-init.log"
  fi

  if [ "$frontend" -eq 1 ]; then
    log "7/9 frontend: verify local dependencies + start Vite+BFF"
    ensure_web_admin_dependencies "$name" "$sd"
    # A slot can be reused by a newer checkout/composition. Vite's on-disk optimized dependency
    # cache is keyed by port for this runner; keeping it across destroy→up allowed React itself and
    # a lazily optimized react-router chunk from different generations to coexist, producing an
    # Invalid hook call in otherwise valid components. The runtime is exclusively owned here, so
    # rebuild this exact slot cache as part of every fresh stack lifecycle.
    local vite_cache_dir="${AURA_VITE_CACHE_DIR:-$REPO_ROOT/web-admin/.vite/$vite_port}"
    case "$vite_cache_dir" in
      "$REPO_ROOT/web-admin/.vite/"*) rm -rf "$vite_cache_dir" ;;
      *) [ -n "${AURA_WEB_COMPOSITION_ROOT:-}" ] || die "external Vite cache requires an explicit thin composition" ;;
    esac
    if [ "$web_mode" = production ]; then
      log "    build production client and SSR from the frozen checkout"
      ( cd "$REPO_ROOT/web-admin" && NODE_ENV=production pnpm build ) >"$sd/logs/web-build.log" 2>&1 \
        || die "production Web build failed — see $sd/logs/web-build.log"
    fi
    spawn_detached "$sd/frontend.pid" "$REPO_ROOT/web-admin" "$sd/logs/frontend.log" \
      env AURA_RUNTIME_NAME="$name" AURA_RUNTIME_OWNERSHIP_TOKEN="$runtime_token" AURA_VITE_CACHE_DIR="${AURA_VITE_CACHE_DIR:-$REPO_ROOT/web-admin/.vite/$vite_port}" VITE_PORT="$vite_port" VITE_HOST=127.0.0.1 BFF_PORT="$bff_port" BFF_HOST=127.0.0.1 SPRING_BOOT_URL="http://127.0.0.1:$server_port" \
      BFF_INTERNAL_URL="http://127.0.0.1:$server_port" AURA_WEB_MODE="$web_mode" SESSION_SECRET_FILE="${SESSION_SECRET_FILE:-}" \
      bash "$SCRIPT_DIR/dev/start-web-stack.sh" fresh
    node "$SCRIPT_DIR/lib/golden-process-stop.mjs" register-supervisor "$name" "$REPO_ROOT" "$DEV" "$(cat "$sd/frontend.pid")" \
      || die "frontend supervisor registration failed"
    # Wait for Vite to start accepting connections (302 → /login is fine). Poll
    # on HTTP status, not body — a 302 has an empty body that a grep-poll would
    # never match (it would stall the full timeout before warm could start).
    poll_http_up "http://127.0.0.1:$vite_port/" 120 || true
    local code; code="$(curl --noproxy '*' -s -m 3 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$vite_port/" 2>/dev/null || true)"
    case "$code" in ""|000) die "Vite did not come up on $vite_port — see $sd/frontend.log";; esac
    local frontend_pid bff_wait
    frontend_pid="$(cat "$sd/frontend.pid")"
    for bff_wait in $(seq 1 120); do
      lsof -nP -iTCP:"$bff_port" -sTCP:LISTEN -t >/dev/null 2>&1 && break
      sleep 1
    done
    # Re-register after exec and listener readiness so the descriptor captures the final supervisor.
    node "$SCRIPT_DIR/lib/golden-process-stop.mjs" register-supervisor "$name" "$REPO_ROOT" "$DEV" "$frontend_pid" \
      || die "ready frontend supervisor registration failed"
    golden_runtime_register_listener "$name" web "$vite_port" "$frontend_pid" "$REPO_ROOT/web-admin" "$runtime_token" \
      || die "Web listener registration failed"
    golden_runtime_register_listener "$name" bff "$bff_port" "$frontend_pid" "$REPO_ROOT/web-admin" "$runtime_token" \
      || die "BFF listener registration failed"
    log "    frontend UP (supervisor pid $(cat "$sd/frontend.pid"), vite http=$code)"
  else
    log "7/9 frontend: skipped (--no-frontend)"
  fi

  if [ "$frontend" -eq 1 ] && [ "$warm" -eq 1 ]; then
    log "8/9 warm: setup → auth storageState → pre-warm heavy routes"
    cmd_warm "$name"
  elif [ "$frontend" -eq 1 ]; then
    log "8/9 warm: skipped (--no-warm; caller's golden self-provisions via --no-deps)"
  else
    log "8/9 warm: skipped (--no-frontend)"
  fi

  if [ "$frontend" -eq 1 ]; then
    cmd_verify_artifacts "$name"
    "$DEV" runtime lifecycle bind "$name" --handler "$SCRIPT_DIR/oss-golden-lifecycle.sh" >/dev/null \
      || die "golden lifecycle binding failed"
  fi
  log "9/9 ready ✓"
  log "    env exports available through the env command; credentials are not printed during startup"
}

# ---- import plugins into a running host-first stack ----------------------------------
cmd_import() {
  local name="$1"; shift
  local sd; sd="$(state_dir "$name")" || return 1
  [ -f "$sd/ports" ] || die "no running stack for '$name' (run 'up' first)"
  read -r server_port _vite_port _bff_port <"$sd/ports"

  local plugin_profile="core" profile_explicit=0
  local plugins=() extra_plugin_roots=()
  local extra_root
  while [ $# -gt 0 ]; do case "$1" in
    --plugin-profile) plugin_profile="$2"; profile_explicit=1; shift 2;;
    --plugin-profile=*) plugin_profile="${1#--plugin-profile=}"; profile_explicit=1; shift;;
    --profile) plugin_profile="$2"; profile_explicit=1; shift 2;;
    --profile=*) plugin_profile="${1#--profile=}"; profile_explicit=1; shift;;
    --extra-plugin-root)
      [ -d "$2" ] || die "extra plugin root does not exist: $2"
      extra_plugin_roots+=("$(cd "$2" && pwd)")
      shift 2
      ;;
    --extra-plugin-root=*)
      extra_root="${1#--extra-plugin-root=}"
      [ -d "$extra_root" ] || die "extra plugin root does not exist: $extra_root"
      extra_plugin_roots+=("$(cd "$extra_root" && pwd)")
      shift
      ;;
    --plugin) plugins+=("$2"); shift 2;;
    --plugin=*) plugins+=("${1#--plugin=}"); shift;;
    --plugins)
      IFS=',' read -r -a plugin_items <<< "$2"
      for plugin_item in "${plugin_items[@]}"; do
        [ -n "$plugin_item" ] && plugins+=("$plugin_item")
      done
      shift 2
      ;;
    --plugins=*)
      IFS=',' read -r -a plugin_items <<< "${1#--plugins=}"
      for plugin_item in "${plugin_items[@]}"; do
        [ -n "$plugin_item" ] && plugins+=("$plugin_item")
      done
      shift
      ;;
    *) die "unknown import arg: $1";;
  esac; done

  if [ "$profile_explicit" -eq 1 ] && [ "$plugin_profile" = "none" ] && [ "${#plugins[@]}" -eq 0 ]; then
    die "--plugin-profile none requires at least one --plugin"
  fi

  local pg_host pg_port pg_user pg_db pg_pass
  if [ -f "$sd/pgenv" ]; then
    read -r pg_host pg_port pg_user pg_db pg_pass <"$sd/pgenv"
  fi

  local args=("--backend-url=http://127.0.0.1:$server_port" "--edition=oss" "--plugin-root=$REPO_ROOT/plugins" "--admin-session-file=$sd/admin-session.json")
  if [ "${#extra_plugin_roots[@]}" -gt 0 ]; then
    for extra_root in "${extra_plugin_roots[@]}"; do
      args+=("--extra-plugin-root=$extra_root")
    done
  fi
  if [ "${#plugins[@]}" -gt 0 ]; then
    args+=("${plugins[@]}")
    log "6.5/9 import plugins (host-first): ${plugins[*]}"
  else
    args+=("--profile=$plugin_profile")
    log "6.5/9 import plugin profile '$plugin_profile' (host-first)"
  fi

  (
    export PGHOST="${pg_host:-127.0.0.1}"
    export PGPORT="${pg_port:-5432}"
    export PGUSER="${pg_user:-auraboot}"
    export PGDATABASE="${pg_db:-aura_boot}"
    export PGPASSWORD="${pg_pass:-auraboot}"
    export PG_HOST="$PGHOST"
    export PG_PORT="$PGPORT"
    export PG_USER="$PGUSER"
    export PG_DB="$PGDATABASE"
    export PG_PASSWORD="$PGPASSWORD"
    "$SCRIPT_DIR/import-plugins.sh" "${args[@]}"
  ) >"$sd/logs/import.log" 2>&1 || die "plugin import failed — see $sd/logs/import.log"
  log "    plugin import OK — see $sd/logs/import.log"
}

# ---- warm (setup → auth storageState → pre-warm heavy routes) ------------------------
# Execute canonical setup, authentication and route readiness exactly once.
# A successful exit must include nonempty execution evidence with no skips/retries.
cmd_warm() {
  local name="$1" sd; sd="$(state_dir "$name")" || return 1
  [ -f "$sd/ports" ] || die "no running stack for '$name' (run 'up' first)"
  local fe="$REPO_ROOT/web-admin"
  local env_exports; env_exports="$(cmd_env "$name")"
  eval "$env_exports"
  local admin_json="${PW_ADMIN_STORAGE_STATE:-${PW_STORAGE_DIR:-tests/storage}/admin.json}"
  [[ "$admin_json" = /* ]] || admin_json="$fe/$admin_json"
  local evidence_root="$AURA_EVIDENCE_ROOT"
  mkdir -p "$evidence_root/playwright" "$sd/logs"

  log "    warm[setup] complete canonical OSS project, once without retries"
  ( cd "$fe" && eval "$env_exports" \
    && PW_PROFILE=oss PW_RESULTS_JSON="$evidence_root/playwright/setup-results.json" \
       PLAYWRIGHT_JSON_OUTPUT_FILE="$evidence_root/playwright/setup-results.json" \
       pnpm exec playwright test --project=setup --no-deps --workers=1 --retries=0 --reporter=line,json \
  ) >>"$sd/logs/warm.log" 2>&1 || die "warm: setup failed; see $sd/logs/warm.log"
  node "$SCRIPT_DIR/dev/oss-gate-results.mjs" "$evidence_root/playwright/setup-results.json" \
    >>"$sd/logs/warm.log" 2>&1 || die "warm: setup execution evidence incomplete"

  rm -f "$admin_json"
  # PW_ROLE_PROJECTS=1 makes auth.setup.ts execute all four logins for real
  # (admin/operator/fixture-blocks/viewer) instead of structurally skipping the
  # three role-gated ones — the zero-skip evidence gate below would otherwise
  # fail with "auth execution evidence incomplete". The precondition is
  # guaranteed by the warm[setup] step above: 01-multi-role-users provisions
  # e2e-operator/e2e-viewer and 03-import-test-fixtures imports the e2et_*
  # roles + fixture pages (that import is enabled by PW_PROFILE=oss here),
  # mirroring the web-admin/scripts/run-auth-regression.mjs composition.
  ( cd "$fe" && eval "$env_exports" \
    && PW_PROFILE=oss PW_ROLE_PROJECTS=1 PW_RESULTS_JSON="$evidence_root/playwright/auth-results.json" \
       PLAYWRIGHT_JSON_OUTPUT_FILE="$evidence_root/playwright/auth-results.json" \
       pnpm exec playwright test --project=auth --no-deps --workers=1 --retries=0 --reporter=line,json \
  ) >>"$sd/logs/warm.log" 2>&1 || die "warm: auth failed; see $sd/logs/warm.log"
  node "$SCRIPT_DIR/dev/oss-gate-results.mjs" "$evidence_root/playwright/auth-results.json" \
    >>"$sd/logs/warm.log" 2>&1 || die "warm: auth execution evidence incomplete"
  node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1])); if(!s.cookies?.some(c=>c.name==="__session" && c.value)) process.exit(1)' "$admin_json" \
    || die "warm: auth produced no session cookie; see $sd/logs/warm.log"

  log "    warm[routes] authenticated report and dashboard smoke"
  ( cd "$fe" && eval "$env_exports" \
    && PW_PROFILE=full PW_RESULTS_JSON="$evidence_root/playwright/warm-route-results.json" \
       PLAYWRIGHT_JSON_OUTPUT_FILE="$evidence_root/playwright/warm-route-results.json" \
       pnpm exec playwright test --project=chromium --no-deps --workers=1 --retries=0 \
         tests/e2e/_golden-stack-warm.spec.ts --reporter=line,json \
  ) >>"$sd/logs/warm.log" 2>&1 || die "warm: route smoke failed; see $sd/logs/warm.log"
  node "$SCRIPT_DIR/dev/oss-gate-results.mjs" "$evidence_root/playwright/warm-route-results.json" \
    >>"$sd/logs/warm.log" 2>&1 || die "warm: route execution evidence incomplete"
  log "    warm OK (setup, auth and route execution verified)"
}

# ---- env -----------------------------------------------------------------------------
cmd_verify_artifacts() {
  node "$SCRIPT_DIR/lib/golden-product-identity.mjs" "$1" "$REPO_ROOT" "$DEV" \
    || die "product artifact verification failed"
  node "$SCRIPT_DIR/lib/oss-stack-identity.mjs" "$WORKSPACE" "$REPO_ROOT" "$1" "$(state_dir "$1")" \
    || die "PF4J/source artifact verification failed"
  node "$SCRIPT_DIR/lib/golden-resume-state.mjs" record "$1" "$REPO_ROOT" "$DEV" \
    || die "retained launch recipe registration failed"
}

cmd_env() {
  local name="$1" sd; sd="$(state_dir "$name")" || return 1
  [ -f "$sd/ports" ] || die "no running stack for '$name' (run 'up' first)"
  read -r server_port vite_port bff_port <"$sd/ports"
  local pg_host pg_port pg_user pg_db pg_pass evidence_root
  if [ -f "$sd/pgenv" ]; then
    read -r pg_host pg_port pg_user pg_db pg_pass <"$sd/pgenv"
  fi
  if [ -f "$sd/evidence-root" ]; then
    evidence_root="$(cat "$sd/evidence-root")"
  else
    evidence_root="$(runtime_env "$name" AURA_EVIDENCE_ROOT)"
  fi
  [ -n "$evidence_root" ] || die "runtime env lacks AURA_EVIDENCE_ROOT; deploy the workspace runtime lifecycle before running this gate"
  mkdir -p "$evidence_root/playwright/evidence" "$evidence_root/logs/seed"
  local storage_dir="${PW_STORAGE_DIR:-$evidence_root/playwright/storage}"
  [[ "$storage_dir" = /* ]] || storage_dir="$REPO_ROOT/web-admin/$storage_dir"
  printf 'export PW_STORAGE_DIR=%q\n' "$storage_dir"
  printf 'export PW_ADMIN_STORAGE_STATE=%q\n' "${PW_ADMIN_STORAGE_STATE:-$storage_dir/admin.json}"
  printf 'export PW_OPERATOR_STORAGE_STATE=%q\n' "${PW_OPERATOR_STORAGE_STATE:-$storage_dir/operator.json}"
  printf 'export PW_VIEWER_STORAGE_STATE=%q\n' "${PW_VIEWER_STORAGE_STATE:-$storage_dir/viewer.json}"
  cat <<EOF
# Playwright env contract for golden specs against '$name' (run from web-admin/):
export PLAYWRIGHT_BASE_URL=http://127.0.0.1:$vite_port
export BACKEND_URL=http://127.0.0.1:$server_port
export BE_PORT=$server_port
export BFF_PORT=$bff_port
export PW_SKIP_WEBSERVER=1
export NO_PROXY=localhost,127.0.0.1
export AURA_EVIDENCE_ROOT=$evidence_root
export AURA_EVIDENCE_DIR=$evidence_root/playwright/evidence
export SEED_LOG_DIR=$evidence_root/logs/seed
export PW_ARTIFACT_DIR=$evidence_root/playwright/artifacts
export PW_REPORT_DIR=$evidence_root/playwright/report
export PW_RESULTS_JSON=$evidence_root/playwright/report/results.json
# Isolated-DB coordinates for the Playwright 'setup' project (00-bootstrap's
# node-postgres invariant checks read PG* / PGHOST etc.); harmless for golden specs.
export PGHOST=${pg_host:-127.0.0.1}
export PGPORT=${pg_port:-5432}
export PGUSER=${pg_user:-auraboot}
export PGDATABASE=${pg_db:-aura_boot}
export PGPASSWORD=${pg_pass:-auraboot}
export PG_HOST=${pg_host:-127.0.0.1}
export PG_PORT=${pg_port:-5432}
export PG_USER=${pg_user:-auraboot}
export PG_DB=${pg_db:-aura_boot}
# example: cd web-admin && eval "\$(../scripts/oss-golden-stack.sh env $name)" \\
#   && npx playwright test -c playwright.gt5.config.ts tests/e2e/designer/designer-lifecycle.spec.ts
# NOTE: 'up' runs an internal warm step (full setup → auth storageState → pre-warm
#       /report-designer + /dashboard), and web-admin/vite.config.ts pre-bundles the
#       heavy lazy-route deps (optimizeDeps.include, #947). The FIRST golden run after
#       'up' is therefore reliable. Fallback if a brand-new route ever cold-reopts:
#       curl --noproxy '*' -s \$PLAYWRIGHT_BASE_URL/<route> once before running.
EOF
  if [ -f "$sd/session-secret.path" ]; then
    printf 'export SESSION_SECRET_FILE=%q\n' "$(cat "$sd/session-secret.path")"
    printf '%s\n' 'export SESSION_SECRET="$(cat "$SESSION_SECRET_FILE")"'
  fi
}

# ---- status --------------------------------------------------------------------------
cmd_status() {
  local name="$1" sd; sd="$(state_dir "$name")" || return 1
  [ -f "$sd/ports" ] || { echo "no stack for '$name'"; return 1; }
  read -r server_port vite_port bff_port <"$sd/ports"
  local be vi
  be="$(curl --noproxy '*' -s -m 3 "http://127.0.0.1:$server_port/actuator/health" 2>/dev/null | grep -o '"status":"UP"' || echo DOWN)"
  vi="$(curl --noproxy '*' -s -m 3 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$vite_port/" 2>/dev/null || true)"
  vi="${vi:-000}"
  echo "backend($server_port)=$be  vite($vite_port)=$vi  bff=$bff_port"
}

# Workspace has already checked capacity, source-set identity and free ports.
cmd_lifecycle_resume() {
  local name="$1"
  acquire_stack_lock
  # Use a separate shell so errexit remains active inside the launch transaction.
  if "$SCRIPT_DIR/oss-golden-stack.sh" lifecycle-resume-run "$name"; then
    return 0
  fi
  node "$SCRIPT_DIR/lib/golden-process-stop.mjs" stop "$name" "$REPO_ROOT" "$DEV" \
    || log "resume cleanup refused unknown or changed process identity; allocation/DB retained"
  die "retained resume failed; Workspace must keep the runtime suspended"
}

cmd_resume_retained() {
  local name="$1" sd recipe run_jar llm_stub_mode logging_config runtime_token server_port vite_port bff_port pg_db redis_db redis_host redis_port isolated_redis_port
  sd="$(state_dir "$name")"
  node "$SCRIPT_DIR/lib/golden-file-storage.mjs" prepare "$name" "$REPO_ROOT" "$DEV" >/dev/null \
    || die "cannot retain runtime file storage"
  recipe="$(node "$SCRIPT_DIR/lib/golden-resume-state.mjs" load "$name" "$REPO_ROOT" "$DEV")" \
    || die "retained launch inputs changed; resume refused"
  web_admin_node_modules_matches_checkout "$REPO_ROOT/web-admin/node_modules" "$REPO_ROOT" \
    || die "retained frontend dependencies are not valid for this checkout; use a fresh up"
  run_jar="$(printf '%s\n' "$recipe" | sed -n '1p')"
  local logging_args=()
  logging_config="$(printf '%s\n' "$recipe" | sed -n '3p')"
  if [ -n "$logging_config" ]; then
    logging_args=("LOGGING_CONFIG=file:$logging_config" "LOGGING_FILE_NAME=$sd/logs/backend.log")
  fi
  redis_host="$(printf '%s\n' "$recipe" | sed -n '4p')"
  redis_port="$(printf '%s\n' "$recipe" | sed -n '5p')"
  isolated_redis_port="$(printf '%s\n' "$recipe" | sed -n '6p')"
  local telemetry_env_args=() telemetry_env_text
  telemetry_env_text="$(node "$SCRIPT_DIR/lib/golden-resume-state.mjs" load-env "$name" "$REPO_ROOT" "$DEV")" || die "retained telemetry configuration refused"
  while IFS= read -r line; do [ -z "$line" ] || telemetry_env_args+=("$line"); done <<< "$telemetry_env_text"
  llm_stub_mode="$(printf '%s\n' "$recipe" | sed -n '2p')"
  server_port="$(runtime_env "$name" SERVER_PORT)"
  vite_port="$(runtime_env "$name" VITE_PORT)"
  bff_port="$(runtime_env "$name" BFF_PORT)"
  pg_db="$(runtime_env "$name" POSTGRES_DB)"
  redis_db="$(runtime_env "$name" REDIS_DATABASE)"
  runtime_token="$("$DEV" runtime process token "$name")" || die "runtime ownership token unavailable"
  if [ -n "$isolated_redis_port" ]; then
    node "$SCRIPT_DIR/lib/golden-private-redis.mjs" start "$name" "$REPO_ROOT" "$DEV" "$isolated_redis_port" 0 \
      || die "retained private Redis startup refused"
  fi
  # The renderer receipt is written by 'up --report-renderer'; resume replays the same
  # registered wiring instead of silently dropping the WYSIWYG export path.
  local renderer_env_args=()
  if [ -f "$sd/report-renderer.env" ]; then
    while IFS= read -r line; do renderer_env_args+=("$line"); done <"$sd/report-renderer.env"
  fi
  local demo_config=()
  if [ -f "$sd/demo-encryption.properties" ]; then
    demo_config=("-Dspring.config.additional-location=file:$sd/demo-encryption.properties")
  fi
  spawn_detached "$sd/backend.pid" "$REPO_ROOT/platform" "$sd/backend.log" \
    env "${logging_args[@]}" ${telemetry_env_args[@]+"${telemetry_env_args[@]}"} AURA_FILE_STORAGE_PATH="$sd/file-storage" MANAGEMENT_HEALTH_DB_ENABLED=false MANAGEMENT_HEALTH_RELIABLEINTEGRATION_ENABLED=false AURA_RUNTIME_NAME="$name" AURA_RUNTIME_OWNERSHIP_TOKEN="$runtime_token" SERVER_PORT="$server_port" SERVER_ADDRESS=127.0.0.1 \
      SPRING_DATASOURCE_URL="jdbc:postgresql://127.0.0.1:5432/${pg_db}?charSet=UTF8" \
      SPRING_DATASOURCE_USERNAME=auraboot SPRING_DATASOURCE_PASSWORD=auraboot \
      SPRING_DATA_REDIS_HOST="$redis_host" SPRING_DATA_REDIS_PORT="$redis_port" SPRING_DATA_REDIS_DATABASE="$redis_db" \
      SPRING_KAFKA_BOOTSTRAP_SERVERS=127.0.0.1:9092 \
      AURA_PLUGINS_DIR="$sd/pf4j-plugins" \
      LOGGING_LEVEL_COM_AURABOOT_FRAMEWORK_META_MAPPER="${AURA_GOLDEN_MAPPER_LOG_LEVEL:-INFO}" \
      LOGGING_LEVEL_COM_AURABOOT_FRAMEWORK_PERMISSION_MAPPER="${AURA_GOLDEN_MAPPER_LOG_LEVEL:-INFO}" \
      LOGGING_LEVEL_COM_AURABOOT_FRAMEWORK_TENANT_MAPPER="${AURA_GOLDEN_MAPPER_LOG_LEVEL:-INFO}" \
      LOGGING_LEVEL_COM_AURABOOT_FRAMEWORK_VIEW_MAPPER="${AURA_GOLDEN_MAPPER_LOG_LEVEL:-INFO}" \
      LOGGING_LEVEL_COM_AURABOOT_FRAMEWORK_USER_MAPPER="${AURA_GOLDEN_MAPPER_LOG_LEVEL:-INFO}" \
      LOGGING_LEVEL_COM_AURABOOT_FRAMEWORK_OBSERVABILITY_MAPPER="${AURA_GOLDEN_MAPPER_LOG_LEVEL:-INFO}" \
      AURA_BUILTIN_PLUGINS_DIR="$REPO_ROOT/plugins" \
      AGENT_LLM_STUB_MODE="$llm_stub_mode" \
      ${renderer_env_args[@]+"${renderer_env_args[@]}"} \
      java ${demo_config[@]+"${demo_config[@]}"} -jar "$run_jar"
  node "$SCRIPT_DIR/lib/golden-process-stop.mjs" register-backend "$name" "$REPO_ROOT" "$DEV" "$(cat "$sd/backend.pid")" \
    || die "backend launch process registration failed"
  poll_http "http://127.0.0.1:$server_port/actuator/health" '"status":"UP"' 150 backend \
    || die "retained backend did not become healthy"
  golden_runtime_register_listener "$name" backend "$server_port" "$(cat "$sd/backend.pid")" "$REPO_ROOT/platform" "$runtime_token" \
    || die "resumed backend listener identity mismatch"
  # Execute the existing frontend commands directly; dev:full would sync/generate plugins.
  spawn_detached "$sd/frontend.pid" "$REPO_ROOT/web-admin" "$sd/frontend.log" \
    env ${telemetry_env_args[@]+"${telemetry_env_args[@]}"} AURA_RUNTIME_NAME="$name" AURA_RUNTIME_OWNERSHIP_TOKEN="$runtime_token" AURA_VITE_CACHE_DIR="${AURA_VITE_CACHE_DIR:-$REPO_ROOT/web-admin/.vite/$vite_port}" VITE_PORT="$vite_port" VITE_HOST=127.0.0.1 BFF_PORT="$bff_port" BFF_HOST=127.0.0.1 \
      SPRING_BOOT_URL="http://127.0.0.1:$server_port" BFF_INTERNAL_URL="http://127.0.0.1:$server_port" \
      bash "$SCRIPT_DIR/dev/start-web-stack.sh" retained
  node "$SCRIPT_DIR/lib/golden-process-stop.mjs" register-supervisor "$name" "$REPO_ROOT" "$DEV" "$(cat "$sd/frontend.pid")" \
    || die "resumed supervisor registration failed"
  poll_http_up "http://127.0.0.1:$vite_port/" 120 || die "retained Web did not become reachable"
  local attempt
  for attempt in $(seq 1 120); do
    lsof -nP -iTCP:"$bff_port" -sTCP:LISTEN -t >/dev/null 2>&1 && break
    sleep 1
  done
  node "$SCRIPT_DIR/lib/golden-process-stop.mjs" register-supervisor "$name" "$REPO_ROOT" "$DEV" "$(cat "$sd/frontend.pid")" \
    || die "ready resumed supervisor registration failed"
  golden_runtime_register_listener "$name" web "$vite_port" "$(cat "$sd/frontend.pid")" "$REPO_ROOT/web-admin" "$runtime_token" \
    || die "resumed Web listener identity mismatch"
  golden_runtime_register_listener "$name" bff "$bff_port" "$(cat "$sd/frontend.pid")" "$REPO_ROOT/web-admin" "$runtime_token" \
    || die "resumed BFF listener identity mismatch"
  # Recheck retained bytes after startup before replacing the old product manifest.
  node "$SCRIPT_DIR/lib/golden-resume-state.mjs" load "$name" "$REPO_ROOT" "$DEV" >/dev/null \
    || die "retained launch inputs changed during resume"
  cmd_verify_artifacts "$name"
  log "resumed '$name' with retained database, artifacts and evidence"
}

assert_stack_stopped() {
  local name="$1" sd pid port
  sd="$(state_dir "$name")" || return 1
  local component
  for component in backend frontend; do
    if [ -f "$sd/$component.pid" ]; then
      pid="$(cat "$sd/$component.pid")"
      if kill -0 "$pid" 2>/dev/null; then
        die "runtime '$name' has a live $component process; use down before rebuilding"
      fi
    fi
  done
  if [ -f "$sd/ports" ]; then
    for port in $(cat "$sd/ports"); do
      [ -z "$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true)" ] \
        || die "runtime '$name' port $port is still occupied; refusing rebuild/cleanup"
    done
  fi
}


# ---- down (stop verified processes, keep runtime/DB) ---------------------------------
cmd_down() {
  node "$SCRIPT_DIR/lib/golden-process-stop.mjs" stop "$1" "$REPO_ROOT" "$DEV" \
    || die "owned process stop refused; runtime/DB retained"
  node "$SCRIPT_DIR/lib/golden-file-storage.mjs" prepare "$1" "$REPO_ROOT" "$DEV" >/dev/null \
    || die "processes stopped but persistent file storage verification failed; source refresh must not proceed"
  log "stopped '$1' verified processes (runtime/DB/files retained)"
}

# ---- destroy (down + infra cleanup + runtime destroy) --------------------------------
cmd_destroy() {
  local name="$1"
  cmd_down "$name"
  log "infra cleanup + runtime destroy '$name'"
  "$DEV" infra cleanup "$name" --yes >/dev/null || die "infra cleanup failed; runtime state retained"
  "$DEV" runtime destroy "$name" --yes >/dev/null || die "runtime destroy failed; golden state retained"
  rm -rf "$(state_dir "$name")"
  log "destroyed '$name' ✓"
}

# ---- dispatch ------------------------------------------------------------------------
[ $# -ge 2 ] || { sed -n '2,30p' "${BASH_SOURCE[0]}"; exit 1; }
sub="$1"; name="$2"; shift 2
case "$sub" in
  up) cmd_up "$name" "$@";;
  import) cmd_import "$name" "$@";;
  warm) cmd_warm "$name";;
  env) cmd_env "$name";;
  status) cmd_status "$name";;
  verify-artifacts) cmd_verify_artifacts "$name";;
  suspend) "$DEV" runtime suspend "$name";;
  resume) "$DEV" runtime resume "$name";;
  lifecycle-resume) cmd_lifecycle_resume "$name";;
  lifecycle-resume-run) cmd_resume_retained "$name";;
  down) cmd_down "$name";;
  destroy) cmd_destroy "$name";;
  *) die "unknown subcommand: $sub (up|import|warm|env|status|verify-artifacts|suspend|resume|down|destroy)";;
esac

STACK_OPERATION_COMPLETE=1
