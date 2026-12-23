#!/usr/bin/env bash
#
# Import AuraBoot plugins into a running backend.
#
# This is the single plugin import executor for host and isolated Docker
# environments. Reset/init scripts decide which profile to import; bootstrap
# setup does not import plugins.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
STACK_DIR="$PROJECT_ROOT/.aura-stack"

SLUG=""
ADMIN_SESSION_FILE=""
PROFILE="core"
EDITION="auto"
BACKEND_URL="${BACKEND_URL:-}"
PLUGIN_ROOT="${PLUGIN_ROOT:-${PLUGINS_DIR:-}}"
ENTERPRISE_PLUGIN_ROOT="${ENTERPRISE_PLUGIN_ROOT:-${ENTERPRISE_PLUGINS_DIR:-}}"
EXTRA_PLUGIN_ROOTS_RAW="${EXTRA_PLUGIN_ROOTS:-${EXTRA_PLUGINS_DIRS:-}}"
EXTRA_PLUGIN_ROOTS=()
PLUGINS=()
PLUGINS_FROM_PROFILE=0
IDENTIFIER_MAPPING_PATH="${IDENTIFIER_MAPPING_PATH:-}"
PLUGIN_IDENTIFIER_MAPPINGS=()
MAPPING_TOOL="$SCRIPT_DIR/dev/plugin-identifier-mapping.py"

usage() {
    cat <<USAGE
Usage: $0 [--slug=<name>] [--profile=core|demo|e2e|enterprise-demo|pcba-agent] [options] [plugin...]

Options:
  --slug=<name>                    Isolated Docker stack slug. When supplied,
                                   backend URL, DB port, and container names are
                                   loaded from .aura-stack/<slug>.env.
  --profile=<name>                 Plugin import profile from scripts/dev/plugin-import-profiles.json.
  --edition=auto|oss|enterprise    Plugin root selection mode:
                                     auto       prefer enterprise root when it exists
                                     oss        only import from OSS plugin root
                                     enterprise prefer enterprise plugin root, then OSS root
  --admin-session-file=<path>      Owned private business session bound to this backend and administrator.
  --backend-url=<url>              Backend base URL for host mode.
  --plugin-root=<path>             OSS plugin root. Host path in host mode; container
                                   path in --slug Docker mode.
  --enterprise-plugin-root=<path>  Enterprise plugin root. Host path in host mode;
                                   container path in --slug Docker mode.
  --extra-plugin-root=<path>       Additional plugin root. Can be passed multiple times.
                                   Host path in host mode; container path in --slug Docker mode.
  --plugin-identifier-mapping=<pluginId>=<path>
                                   Mapping only for one selected manifest pluginId.
                                   Repeat for distinct plugins; cannot overlap the global flag.
  --identifier-mapping=<path>      Identifier-mapping JSON (plugin rename upgrade).
                                   Passed to every import-directory-sync call as
                                   identifierMappingPath; the backend migrates
                                   legacy-identifier physical-table rows into the
                                   freshly imported identifiers. Can also be set
                                   via the IDENTIFIER_MAPPING_PATH environment variable.

Environment:
  ADMIN_EMAIL        default: admin@auraboot.com
  ADMIN_PASSWORD     default: Test2026x
  IMPORT_ATTEMPTS    default: 2
  SKIP_BOM_DEFAULT_SEED set to 1 to skip bom:seed_defaults after BOM plugin import
  EXTRA_PLUGIN_ROOTS colon-separated additional plugin roots
  IDENTIFIER_MAPPING_PATH  same as --identifier-mapping=<path>
USAGE
}

for arg in "$@"; do
    case "$arg" in
        --slug=*) SLUG="${arg#--slug=}" ;;
        --profile=*) PROFILE="${arg#--profile=}" ;;
        --edition=*) EDITION="${arg#--edition=}" ;;
        --admin-session-file=*) ADMIN_SESSION_FILE="${arg#--admin-session-file=}" ;;
        --backend-url=*) BACKEND_URL="${arg#--backend-url=}" ;;
        --plugin-root=*) PLUGIN_ROOT="${arg#--plugin-root=}" ;;
        --enterprise-plugin-root=*) ENTERPRISE_PLUGIN_ROOT="${arg#--enterprise-plugin-root=}" ;;
        --extra-plugin-root=*) EXTRA_PLUGIN_ROOTS+=("${arg#--extra-plugin-root=}") ;;
        --plugin-identifier-mapping=*) PLUGIN_IDENTIFIER_MAPPINGS+=("${arg#--plugin-identifier-mapping=}") ;;
        --identifier-mapping=*) IDENTIFIER_MAPPING_PATH="${arg#--identifier-mapping=}" ;;
        --help|-h) usage; exit 0 ;;
        --*) echo "ERROR: unknown argument: $arg" >&2; usage; exit 2 ;;
        *) PLUGINS+=("$arg") ;;
    esac
done

case "$EDITION" in
    auto|oss|enterprise) ;;
    *) echo "ERROR: unknown edition: $EDITION" >&2; exit 2 ;;
esac

PROJECT_NAME=""
BACKEND_CONTAINER=""
POSTGRES_CONTAINER=""
DB_USER="${PG_USER:-${PGUSER:-auraboot}}"
DB_NAME="${PG_DB:-${PGDATABASE:-aura_boot}}"

if [ -n "$SLUG" ]; then
    STACK_ENV_FILE="$STACK_DIR/${SLUG}.env"
    if [ ! -f "$STACK_ENV_FILE" ]; then
        echo "ERROR: stack env file not found: $STACK_ENV_FILE" >&2
        echo "       start the stack first with scripts/dev/start-isolated.sh --slug=$SLUG" >&2
        exit 2
    fi
    # shellcheck disable=SC1090
    source "$STACK_ENV_FILE"

    PROJECT_NAME="${COMPOSE_PROJECT_NAME:-auraboot-$SLUG}"
    BACKEND_URL="${BACKEND_URL:-http://localhost:${BE_PORT}}"
    BACKEND_CONTAINER="${PROJECT_NAME}-backend"
    POSTGRES_CONTAINER="${PROJECT_NAME}-postgres"
    DB_USER="${PG_USER:-auraboot}"
    DB_NAME="${PG_DB:-aura_boot}"
    PLUGIN_ROOT="${PLUGIN_ROOT:-/app/plugins}"
    ENTERPRISE_PLUGIN_ROOT="${ENTERPRISE_PLUGIN_ROOT:-/app/plugins-enterprise}"
else
    BACKEND_URL="${BACKEND_URL:-http://localhost:${BE_PORT:-6443}}"
    PLUGIN_ROOT="${PLUGIN_ROOT:-$PROJECT_ROOT/plugins}"
    if [ -z "$ENTERPRISE_PLUGIN_ROOT" ] && [ -n "${AURA_ENTERPRISE_ROOT:-}" ]; then
        ENTERPRISE_PLUGIN_ROOT="$AURA_ENTERPRISE_ROOT/plugins"
    fi
fi

if [ -n "$EXTRA_PLUGIN_ROOTS_RAW" ]; then
    IFS=':' read -r -a env_extra_roots <<< "$EXTRA_PLUGIN_ROOTS_RAW"
    for root in "${env_extra_roots[@]}"; do
        if [ -n "$root" ]; then
            EXTRA_PLUGIN_ROOTS+=("$root")
        fi
    done
fi

if [ -z "$SLUG" ]; then
    DEFAULT_AURA_QUOTE_PLUGIN_ROOT="$(cd "$PROJECT_ROOT/.." 2>/dev/null && pwd)/aura-quote/plugin-aura"
    if [ -d "$DEFAULT_AURA_QUOTE_PLUGIN_ROOT" ]; then
        EXTRA_PLUGIN_ROOTS+=("$DEFAULT_AURA_QUOTE_PLUGIN_ROOT")
    fi
fi

ADMIN_EMAIL="${ADMIN_EMAIL:-admin@auraboot.com}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-Test2026x}"
IMPORT_ATTEMPTS="${IMPORT_ATTEMPTS:-2}"
PROFILE_CONFIG="$PROJECT_ROOT/scripts/dev/plugin-import-profiles.json"

if [ "$PROFILE" = "default" ]; then
    echo "WARNING: deprecated profile: default; use core, demo, e2e, enterprise-demo, or pcba-agent" >&2
fi

load_profile_plugins() {
    local profile="$1"
    python3 - "$PROFILE_CONFIG" "$profile" <<'PY'
import json
import sys

config_path, profile = sys.argv[1], sys.argv[2]
with open(config_path, encoding='utf-8') as f:
    profiles = json.load(f)

plugins = profiles.get(profile)
if not isinstance(plugins, list) or any(not isinstance(item, str) or not item for item in plugins):
    known = ', '.join(sorted(profiles))
    print(f"ERROR: unknown or invalid profile: {profile}. Known profiles: {known}", file=sys.stderr)
    sys.exit(2)

for plugin in plugins:
    print(plugin)
PY
}

if [ "${#PLUGINS[@]}" -eq 0 ]; then
    PLUGINS_FROM_PROFILE=1
    while IFS= read -r plugin; do
        PLUGINS+=("$plugin")
    done < <(load_profile_plugins "$PROFILE")
fi

if [ "${#PLUGINS[@]}" -eq 0 ]; then
    echo "ERROR: no plugins selected" >&2
    exit 2
fi

# Retired optional packages and replaced wrappers must not resolve from stale roots.
# Reject before login and path discovery so stale checkout roots cannot revive them.
for selected_plugin in "${PLUGINS[@]}"; do
    selected_name="${selected_plugin%/}"
    selected_name="${selected_name##*/}"
    case "$selected_name" in
        dataquality-observability|com.auraboot.dataquality-observability)
            echo "ERROR: retired plugin dataquality-observability; no replacement; GE validation support has been retired" >&2
            exit 2 ;;
        airflow-observability|com.auraboot.airflow-observability)
            echo "ERROR: retired plugin airflow-observability; no replacement; Core webhook support is unchanged" >&2
            exit 2 ;;
        pcba-warehouse|com.auraboot.pcba-warehouse)
            echo "ERROR: retired plugin pcba-warehouse; import inventory; manufacturing roles come from pcba-solution" >&2
            exit 2 ;;
        quarry-solution|com.auraboot.quarry-solution)
            echo "ERROR: retired plugin quarry-solution; use --profile=quarry-delivery" >&2
            exit 2 ;;
        marketing-crm-demo|com.auraboot.marketing-crm-demo)
            echo "ERROR: retired plugin marketing-crm-demo; use showcase/media/marketing-crm (no plugin import)" >&2
            exit 2 ;;
    esac
done

path_has_plugin() {
    local path="$1"
    if [ -n "$BACKEND_CONTAINER" ]; then
        docker exec "$BACKEND_CONTAINER" sh -lc "[ -f '$path/plugin.json' ]" >/dev/null 2>&1
    else
        if [ -f "$path/plugin.json" ]; then
            return 0
        fi
        case "$path" in
            /app/plugins/*)
                [ -f "$PROJECT_ROOT/plugins/${path#/app/plugins/}/plugin.json" ]
                ;;
            /app/plugins-enterprise/*)
                if [ -n "${AURA_ENTERPRISE_ROOT:-}" ]; then
                    [ -f "$AURA_ENTERPRISE_ROOT/plugins/${path#/app/plugins-enterprise/}/plugin.json" ]
                else
                    return 1
                fi
                ;;
            *)
                return 1
                ;;
        esac
    fi
}

container_plugin_path() {
    local plugin="$1"
    local candidate

    # Bare profile entries are plugin names, never filesystem paths. Requiring
    # an absolute path here prevents the caller's cwd from turning a plugin
    # name into a relative import path rejected by the backend API.
    if [[ "$plugin" = /* ]] && path_has_plugin "$plugin"; then
        printf '%s\n' "$plugin"
        return 0
    fi

    case "$EDITION" in
        oss)
            candidate="$PLUGIN_ROOT/$plugin"
            if path_has_plugin "$candidate"; then
                printf '%s\n' "$candidate"
                return 0
            fi
            ;;
        auto|enterprise)
            if [ -n "$ENTERPRISE_PLUGIN_ROOT" ]; then
                candidate="$ENTERPRISE_PLUGIN_ROOT/$plugin"
                if path_has_plugin "$candidate"; then
                    printf '%s\n' "$candidate"
                    return 0
                fi
            fi
            candidate="$PLUGIN_ROOT/$plugin"
            if path_has_plugin "$candidate"; then
                printf '%s\n' "$candidate"
                return 0
            fi
            ;;
    esac

    for root in "${EXTRA_PLUGIN_ROOTS[@]}"; do
        candidate="$root/$plugin"
        if path_has_plugin "$candidate"; then
            printf '%s\n' "$candidate"
            return 0
        fi
    done
    return 1
}

# Resolve every mapped plugin before any health/login/import HTTP request.
selected_mapping_plugins='{}'
if [ "${#PLUGIN_IDENTIFIER_MAPPINGS[@]}" -gt 0 ]; then
    for plugin in "${PLUGINS[@]}"; do
        path="$(container_plugin_path "$plugin")" || { echo "ERROR: selected mapping plugin path not found" >&2; exit 2; }
        if [ -n "$BACKEND_CONTAINER" ]; then
            manifest_json="$(docker exec "$BACKEND_CONTAINER" cat "$path/plugin.json")"
        else
            manifest_path="$path/plugin.json"
            if [ ! -f "$manifest_path" ]; then
                case "$path" in
                    /app/plugins/*) manifest_path="$PROJECT_ROOT/plugins/${path#/app/plugins/}/plugin.json" ;;
                    /app/plugins-enterprise/*) manifest_path="${AURA_ENTERPRISE_ROOT:?}/plugins/${path#/app/plugins-enterprise/}/plugin.json" ;;
                esac
            fi
            manifest_json="$(cat "$manifest_path")"
        fi
        selected_mapping_plugins="$(python3 - "$selected_mapping_plugins" "$path" "$manifest_json" <<'PYMAP'
import json,sys
selected=json.loads(sys.argv[1]); manifest=json.loads(sys.argv[3]); identity=manifest.get('pluginId')
if not isinstance(identity,str) or not identity or sys.argv[2] in selected:
    raise ValueError('Invalid or duplicate selected plugin path')
selected[sys.argv[2]]=identity
print(json.dumps(selected))
PYMAP
)"
    done
fi
if [ "${#PLUGIN_IDENTIFIER_MAPPINGS[@]}" -gt 0 ]; then
    identifier_mapping_plan="$(python3 "$MAPPING_TOOL" plan "$IDENTIFIER_MAPPING_PATH" "$selected_mapping_plugins" "${PLUGIN_IDENTIFIER_MAPPINGS[@]}")"
else
    identifier_mapping_plan="$(python3 "$MAPPING_TOOL" plan "$IDENTIFIER_MAPPING_PATH" "$selected_mapping_plugins")"
fi

echo "Importing plugins into ${PROJECT_NAME:-host backend} ($BACKEND_URL)"
echo "Profile: $PROFILE; edition: $EDITION"
echo "Plugin root: $PLUGIN_ROOT"
if [ -n "$ENTERPRISE_PLUGIN_ROOT" ]; then
    echo "Enterprise plugin root: $ENTERPRISE_PLUGIN_ROOT"
fi
if [ "${#EXTRA_PLUGIN_ROOTS[@]}" -gt 0 ]; then
    echo "Extra plugin roots: ${EXTRA_PLUGIN_ROOTS[*]}"
fi
echo "Plugins (${#PLUGINS[@]}): ${PLUGINS[*]}"

# Transient failures (load, slow disk, network hiccup on remote backends) used to
# surface as a bare "{}" and a hard exit right after a healthy wait loop. Probe
# with a timeout and short retries before giving up.
health='{}'
for _attempt in 1 2 3 4 5; do
    health="$(NO_PROXY=localhost curl -s --max-time 5 "$BACKEND_URL/actuator/health" 2>/dev/null || echo '{}')"
    status="$(printf '%s' "$health" | python3 -c "import sys,json; print(json.load(sys.stdin).get('status',''))" 2>/dev/null || echo "")"
    [ "$status" = "UP" ] && break
    sleep 2
done
if [ "$status" != "UP" ]; then
    echo "ERROR: backend is not healthy after 5 attempts: $health" >&2
    exit 1
fi

if [ -n "$ADMIN_SESSION_FILE" ]; then
    jwt="$(AURA_CORE_BASE_URL="$BACKEND_URL" ADMIN_EMAIL="$ADMIN_EMAIL" ADMIN_PASSWORD="$ADMIN_PASSWORD" \
        AURA_ADMIN_SESSION_FILE="$ADMIN_SESSION_FILE" python3 -B "$SCRIPT_DIR/application/core-admin-session.py")" \
        || { echo "ERROR: runtime administrator session is unavailable" >&2; exit 1; }
else
login_resp="$(NO_PROXY=localhost curl -s -X POST "$BACKEND_URL/api/auth/login" \
    -H "Content-Type: application/json" \
    -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}")"
jwt="$(printf '%s' "$login_resp" | python3 -c "import sys,json; print(json.load(sys.stdin).get('data',{}).get('jwt',''))" 2>/dev/null || echo "")"
tenant_id="$(printf '%s' "$login_resp" | python3 -c "import sys,json; print(json.load(sys.stdin).get('data',{}).get('tenantId',''))" 2>/dev/null || echo "")"

if [ -z "$jwt" ] || [ "$jwt" = "None" ]; then
    echo "ERROR: admin login failed: $login_resp" >&2
    exit 1
fi

if [ -z "$tenant_id" ] || [ "$tenant_id" = "None" ]; then
    spaces="$(NO_PROXY=localhost curl -s "$BACKEND_URL/api/tenant-selection/my-spaces" \
        -H "Authorization: Bearer $jwt")"
    biz_tenant="$(printf '%s' "$spaces" | python3 -c "
import sys,json
for item in json.load(sys.stdin).get('data',[]):
    if item.get('spaceType') == 'business' and item.get('tenantId'):
        print(item.get('tenantId'))
        break
" 2>/dev/null || echo "")"
    if [ -z "$biz_tenant" ]; then
        echo "ERROR: no business tenant found: $spaces" >&2
        exit 1
    fi
    select_resp="$(NO_PROXY=localhost curl -s -X POST "$BACKEND_URL/api/tenant-selection/process" \
        -H "Authorization: Bearer $jwt" \
        -H "Content-Type: application/json" \
        -d "{\"action\":\"select\",\"tenantId\":$biz_tenant}")"
    selected_jwt="$(printf '%s' "$select_resp" | python3 -c "import sys,json; print(json.load(sys.stdin).get('data',{}).get('jwt',''))" 2>/dev/null || echo "")"
    if [ -n "$selected_jwt" ] && [ "$selected_jwt" != "None" ]; then
        jwt="$selected_jwt"
    else
        echo "ERROR: tenant selection failed: $select_resp" >&2
        exit 1
    fi
fi

fi

# Select optional profile resources using the authenticated verified assembly.
# Preflight the entire selection before the first resource write. Existing installed
# resources/history are retained when the backend is switched to base.
application_capabilities="$(NO_PROXY=localhost curl -fs --max-time 5 "$BACKEND_URL/api/application/capabilities" \
    -H "Authorization: Bearer $jwt" -H "Accept: application/json" || true)"
if ! printf '%s' "$application_capabilities" | python3 -c 'import json,sys; json.load(sys.stdin)' >/dev/null 2>&1; then
    application_capabilities='{}'
fi
assembly_selected_plugins=()
for plugin in "${PLUGINS[@]}"; do
    path="$(container_plugin_path "$plugin")" || { echo "ERROR: plugin path not found: $plugin" >&2; exit 2; }
    if [ -n "$BACKEND_CONTAINER" ]; then
        manifest_json="$(docker exec "$BACKEND_CONTAINER" cat "$path/plugin.json")"
    else
        manifest_path="$path/plugin.json"
        if [ ! -f "$manifest_path" ]; then
            case "$path" in
                /app/plugins/*) manifest_path="$PROJECT_ROOT/plugins/${path#/app/plugins/}/plugin.json" ;;
                /app/plugins-enterprise/*) manifest_path="${AURA_ENTERPRISE_ROOT:?}/plugins/${path#/app/plugins-enterprise/}/plugin.json" ;;
            esac
        fi
        manifest_json="$(cat "$manifest_path")"
    fi
    decision="$(node "$SCRIPT_DIR/dev/plugin-assembly.mjs" "$manifest_json" "$application_capabilities" "$PLUGINS_FROM_PROFILE")" \
        || { echo "ERROR: assembly preflight failed for $plugin; no plugins imported" >&2; exit 2; }
    if [ "$decision" = omit ]; then
        echo "  OMIT $plugin: optional agent module is not installed (profile selection)"
    else
        assembly_selected_plugins+=("$plugin")
    fi
done
if [ "${#assembly_selected_plugins[@]}" -eq 0 ]; then
    echo "Plugin import complete: every optional profile entry was omitted for this assembly."
    exit 0
fi
PLUGINS=("${assembly_selected_plugins[@]}")

import_plugin_once() {
    local path="$1"
    local resp result
    local import_body
    import_body="$(python3 "$MAPPING_TOOL" request "$path" "$identifier_mapping_plan")" || return 2

    resp="$(NO_PROXY=localhost curl -s -X POST "$BACKEND_URL/api/plugins/import/import-directory-sync" \
        -H "Authorization: Bearer $jwt" \
        -H "Content-Type: application/json" \
        -d "$import_body")"
    result="$(printf '%s' "$resp" | python3 -c "
import sys,json
try:
    d=json.load(sys.stdin)
except Exception:
    print('parse-error')
    sys.exit(0)
if d.get('success') is True or d.get('code') == '0':
    plugin_id = d.get('pluginId') or d.get('data', {}).get('pluginId') or ''
    plugin_pid = d.get('pluginPid') or d.get('data', {}).get('pluginPid') or ''
    if plugin_id and plugin_pid:
        migrations = d.get('dataMigrations') or (d.get('data') or {}).get('dataMigrations') or []
        migrated_rows = sum(int(m.get('rowsMigrated') or 0) for m in migrations)
        suffix = ''
        if migrations:
            suffix = '\\tdataMigrations:%d models:%d rows' % (len(migrations), migrated_rows)
        print('ok\\t' + plugin_id + '\\t' + plugin_pid + suffix)
    elif plugin_id:
        print('missing pluginPid in import response')
    else:
        print('missing pluginId in import response')
else:
    print(d.get('errorMessage') or d.get('message') or str(d)[:300])
" 2>/dev/null || echo "$resp")"
    printf '%s\n' "$result"
}

failures=()
successful_plugin_ids=()
successful_plugin_pids=()
successful_plugin_paths=()
for plugin in "${PLUGINS[@]}"; do
    if ! path="$(container_plugin_path "$plugin")"; then
        echo "  FAIL $plugin: plugin.json not found in configured plugin roots"
        failures+=("$plugin: missing")
        continue
    fi

    result=""
    imported=0
    attempt=1
    while [ "$attempt" -le "$IMPORT_ATTEMPTS" ]; do
        printf '  Importing %-24s ' "$plugin"
        if [ "$attempt" -gt 1 ]; then
            printf '(retry %s/%s) ' "$attempt" "$IMPORT_ATTEMPTS"
        fi

        result="$(import_plugin_once "$path")"
        if [[ "$result" == ok$'\t'* ]]; then
            IFS=$'\t' read -r _ imported_plugin_id imported_plugin_pid imported_plugin_migrations <<< "$result"
            successful_plugin_ids+=("$imported_plugin_id")
            successful_plugin_pids+=("$imported_plugin_pid")
            successful_plugin_paths+=("$path")
            if [ -n "${imported_plugin_migrations:-}" ]; then
                echo "  $imported_plugin_migrations"
            fi
            imported=1
            echo "OK ($path)"
            break
        fi

        echo "FAIL ($result)"
        if [ "$attempt" -lt "$IMPORT_ATTEMPTS" ]; then
            sleep "$attempt"
        fi
        attempt=$((attempt + 1))
    done

    if [ "$imported" -ne 1 ]; then
        failures+=("$plugin: $result")
    fi
done

run_import_history_query() {
    local sql="$1"
    if [ -n "$POSTGRES_CONTAINER" ]; then
        docker exec "$POSTGRES_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -Atc "$sql"
        return
    fi

    local pg_host="${PG_HOST:-${PGHOST:-localhost}}"
    local pg_port="${PG_PORT:-${PGPORT:-5432}}"
    local pg_user="${PG_USER:-${PGUSER:-${USER:-ghj}}}"
    local pg_db="${PG_DB:-${PGDATABASE:-aura_boot}}"

    if [ -n "${PG_PASSWORD:-${PGPASSWORD:-}}" ]; then
        PGPASSWORD="${PG_PASSWORD:-${PGPASSWORD}}" psql -h "$pg_host" -p "$pg_port" -U "$pg_user" -d "$pg_db" -Atc "$sql"
    else
        psql -h "$pg_host" -p "$pg_port" -U "$pg_user" -d "$pg_db" -Atc "$sql"
    fi
}

verify_latest_import_statuses() {
    local plugin_id plugin_pid index values_sql failed_rows query

    if [ "${#successful_plugin_ids[@]}" -eq 0 ]; then
        echo "ERROR: no successful plugin IDs were captured for latest-status verification" >&2
        return 1
    fi

    if [ "${#successful_plugin_pids[@]}" -ne "${#successful_plugin_ids[@]}" ]; then
        echo "ERROR: incomplete import receipts for latest-status verification" >&2
        return 1
    fi

    values_sql=""
    for index in "${!successful_plugin_ids[@]}"; do
        plugin_id="${successful_plugin_ids[$index]}"
        plugin_pid="${successful_plugin_pids[$index]}"
        if [[ ! "$plugin_pid" =~ ^[A-Za-z0-9_-]+$ ]]; then
            echo "ERROR: unsafe pluginPid returned by import API" >&2
            return 1
        fi
        if [[ ! "$plugin_id" =~ ^[A-Za-z0-9._-]+$ ]]; then
            echo "ERROR: unsafe pluginId returned by import API: $plugin_id" >&2
            return 1
        fi
        values_sql="${values_sql}('$plugin_id','$plugin_pid'),"
    done
    values_sql="${values_sql%,}"

    query="
with expected(plugin_id, plugin_pid) as (values $values_sql),
batch_owner as (
  select min(p.tenant_id) as tenant_id
  from expected e
  join ab_plugin p on p.pid = e.plugin_pid and p.plugin_id = e.plugin_id
  having count(p.tenant_id) = (select count(*) from expected)
     and count(distinct p.tenant_id) = 1
),
latest as (
  -- A failed import may have no plugin PID. Filter by tenant before ranking.
  select distinct on (plugin_id) plugin_id, plugin_pid, status
  from ab_plugin_import_history
  where tenant_id = (select tenant_id from batch_owner)
    and plugin_id in (select plugin_id from expected)
  order by plugin_id, id desc
)
select e.plugin_id || '|' || case
  when l.status = 'success' and l.plugin_pid is distinct from e.plugin_pid then 'receipt mismatch'
  else coalesce(l.status, 'missing') end
from expected e
left join latest l using (plugin_id)
where coalesce(l.status, 'missing') != 'success' or l.plugin_pid is distinct from e.plugin_pid
"
    local error_file
    error_file="$(mktemp -t aura-import-history.XXXXXX)"
    if ! failed_rows="$(run_import_history_query "$query" 2>"$error_file")"; then
        echo "ERROR: could not verify latest plugin import statuses" >&2
        cat "$error_file" >&2 || true
        rm -f "$error_file"
        return 1
    fi
    rm -f "$error_file"

    if [ -n "$failed_rows" ]; then
        while IFS='|' read -r plugin_id status; do
            echo "ERROR: $plugin_id latest import status is not success: $status" >&2
        done <<< "$failed_rows"
        return 1
    fi
}

# Phase 2 of the two-phase cross-plugin reference fix. The per-plugin imports above ran with
# deferReferenceValidation=true, so a command referencing a model owned by another plugin not yet
# imported in this batch was allowed through (cyclic crm↔sales). Now that the whole batch is
# imported, re-enforce integrity: any command whose modelCode still resolves to no model is a
# genuine dangling reference and must fail the reset.
verify_reference_integrity() {
    local resp summary
    resp="$(NO_PROXY=localhost curl -s -X POST "$BACKEND_URL/api/plugins/import/verify-reference-integrity" \
        -H "Authorization: Bearer $jwt" \
        -H "Content-Type: application/json")"
    summary="$(printf '%s' "$resp" | python3 -c "
import sys,json
try:
    d=json.load(sys.stdin)
except Exception:
    print('parse-error')
    sys.exit(0)
if d.get('valid') is True:
    print('ok')
else:
    refs=d.get('danglingReferences') or []
    if refs:
        for r in refs:
            print('dangling\\t'+str(r))
    else:
        print('dangling\\t'+str(d)[:300])
" 2>/dev/null || echo "parse-error")"

    if [ "$summary" = "ok" ]; then
        echo "Reference-integrity sweep: OK (no dangling cross-plugin references)"
        return 0
    fi
    echo "ERROR: closing reference-integrity sweep found unresolved cross-plugin references:" >&2
    printf '%s\n' "$summary" | sed 's/^dangling'$'\t''/  - /' >&2
    return 1
}

# Roles may reference permissions generated by a later plugin. Bind declarations only;
# this endpoint neither re-imports models nor creates roles/permissions or seed members.
reconcile_batch_role_permissions() {
    local path resp summary
    for path in "${successful_plugin_paths[@]}"; do
        resp="$(NO_PROXY=localhost curl -s -X POST "$BACKEND_URL/api/plugins/import/reconcile-directory-role-permissions" \
            -H "Authorization: Bearer $jwt" -H "Content-Type: application/json" \
            -d "{\"path\":\"$path\"}")"
        summary="$(printf '%s' "$resp" | python3 -c '
import sys,json
try:
    d=json.load(sys.stdin)
    print("ok" if str(d.get("code")) == "0" else d.get("message") or str(d)[:300])
except Exception:
    print("parse-error")
')"
        if [ "$summary" != "ok" ]; then
            echo "ERROR: declared role permission reconciliation failed for $path: $summary" >&2
            return 1
        fi
    done
    echo "Declared role permission reconciliation: OK (${#successful_plugin_paths[@]} plugins)"
}

enable_imported_plugins() {
    local plugin_pid resp summary

    if [ "${#successful_plugin_pids[@]}" -ne "${#successful_plugin_ids[@]}" ]; then
        echo "ERROR: successful plugin ID/PID counts differ" >&2
        return 1
    fi

    for plugin_pid in "${successful_plugin_pids[@]}"; do
        if [[ ! "$plugin_pid" =~ ^[A-Za-z0-9_-]+$ ]]; then
            echo "ERROR: unsafe pluginPid returned by import API: $plugin_pid" >&2
            return 1
        fi
        resp="$(NO_PROXY=localhost curl -s -X POST "$BACKEND_URL/api/plugins/$plugin_pid/enable" \
            -H "Authorization: Bearer $jwt" \
            -H "Content-Type: application/json")"
        summary="$(printf '%s' "$resp" | python3 -c "
import sys,json
try:
    d=json.load(sys.stdin)
except Exception:
    print('parse-error')
    sys.exit(0)
data=d.get('data') or {}
if str(d.get('code')) == '0' and data.get('status') == 'active':
    print('ok')
else:
    print(d.get('message') or d.get('errorMessage') or str(d)[:300])
" 2>/dev/null || echo "parse-error")"
        if [ "$summary" != "ok" ]; then
            echo "ERROR: failed to enable imported plugin $plugin_pid: $summary" >&2
            return 1
        fi
    done

    echo "Plugin activation: OK (${#successful_plugin_pids[@]} enabled)"
}

bom_standardization_imported() {
    local plugin_id

    for plugin_id in "${successful_plugin_ids[@]}"; do
        if [ "$plugin_id" = "com.auraboot.bom-standardization" ]; then
            return 0
        fi
    done
    return 1
}

seed_bom_defaults_if_imported() {
    local resp summary

    if [ "${SKIP_BOM_DEFAULT_SEED:-0}" = "1" ] || [ "${SKIP_SEED:-0}" = "1" ]; then
        echo "BOM default seed: skipped (SKIP_BOM_DEFAULT_SEED/SKIP_SEED=1)"
        return 0
    fi

    if ! bom_standardization_imported; then
        return 0
    fi

    echo "BOM default seed: running bom:seed_defaults"
    resp="$(NO_PROXY=localhost curl -s -X POST "$BACKEND_URL/api/meta/commands/execute/bom:seed_defaults" \
        -H "Authorization: Bearer $jwt" \
        -H "Content-Type: application/json" \
        -d '{"payload":{}}')"
    summary="$(printf '%s' "$resp" | python3 -c "
import sys,json
try:
    d=json.load(sys.stdin)
except Exception:
    print('parse-error')
    sys.exit(0)

ok = d.get('success') is True or d.get('code') in (0, '0')
if not ok:
    print(d.get('errorMessage') or d.get('message') or str(d)[:300])
    sys.exit(0)

data = d.get('data') or {}
if isinstance(data, dict):
    for key in ('inserted', 'insertedCounts', 'counts'):
        value = data.get(key)
        if isinstance(value, dict):
            parts = [f'{k}={v}' for k, v in value.items()]
            if parts:
                print('ok\\t' + ', '.join(parts))
                sys.exit(0)
    parts = [f'{k}={v}' for k, v in data.items() if isinstance(v, (str, int, float, bool))]
    if parts:
        print('ok\\t' + ', '.join(parts))
        sys.exit(0)

print('ok')
" 2>/dev/null || echo "$resp")"

    if [ "$summary" = "ok" ]; then
        echo "BOM default seed: OK"
        return 0
    fi
    if [[ "$summary" == ok$'\t'* ]]; then
        echo "BOM default seed: OK (${summary#*$'\t'})"
        return 0
    fi

    echo "ERROR: bom:seed_defaults failed: $summary" >&2
    echo "Response: $resp" >&2
    return 1
}

if [ "${#failures[@]}" -gt 0 ]; then
    echo "ERROR: ${#failures[@]} plugin import(s) failed:" >&2
    printf '  - %s\n' "${failures[@]}" >&2
    exit 1
fi

# Check original import receipts before any post-import work.
verify_latest_import_statuses
verify_reference_integrity
reconcile_batch_role_permissions

# Page contributions and other lifecycle-aware runtime extensions are deliberately
# invisible while their owning plugin remains merely installed. Directory import
# persists config resources, then this explicit activation phase makes the complete
# imported plugin active only after the cross-plugin reference sweep succeeds.
enable_imported_plugins

seed_bom_defaults_if_imported

verify_latest_import_statuses

echo "Plugin import complete."
