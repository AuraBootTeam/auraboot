# Sourced by oss-golden-stack.sh. Preserve the full backend set on every start.
golden_validate_import_selection() {
  local choice plugin found
  local ordered=()
  for choice in "${import_only[@]}"; do
    [[ "$choice" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]] || return 1
    found=0
    for plugin in "${import_plugins[@]}"; do
      if [ "$plugin" = "$choice" ]; then found=1; break; fi
    done
    [ "$found" = 1 ] || return 1
  done
  # Preserve dependency order even when callers repeat or reorder flags.
  for plugin in "${import_plugins[@]}"; do
    for choice in "${import_only[@]}"; do
      if [ "$choice" = "$plugin" ]; then
        ordered+=("$plugin")
        break
      fi
    done
  done
  import_only=("${ordered[@]}")
}

# Gradle tracks sources, classpaths and outputs. Never assume a JAR is valid
# based on its timestamp. Keep the staging/hash/manifest checks in the caller.
golden_build_plugin_groups() {
  local spec name dir backend root project task i j total=0
  local projects=() tasks=() groups=() args=()
  local logfile="$sd/logs/plugin-groups.log"
  : >"$logfile" || return 1
  for spec in "$@"; do
    IFS=$'\t' read -r name dir backend _ <<<"$spec"
    [ -d "$backend" ] || return 1
    root="$(dirname "$dir")"
    project="$backend"
    task=jar
    # Only the standalone plugins aggregator guarantees :name:backend:jar.
    if [ "$backend" = "$dir/backend" ] && [ "$dir" = "$root/$name" ] &&
       [ -f "$root/settings.gradle" ] && [ -f "$dir/backend/build.gradle" ] &&
       grep -Fq "rootProject.name = 'auraboot-plugins'" "$root/settings.gradle"; then
      project="$root"
      task=":$name:backend:jar"
    fi
    for ((i=0; i<total; i++)); do
      if [ "${projects[i]}" = "$project" ]; then break; fi
    done
    if [ "$i" = "$total" ]; then projects[i]="$project"; total=$((total+1)); fi
    tasks+=("$task")
    groups+=("$i")
  done
  for ((i=0; i<total; i++)); do
    args=()
    for ((j=0; j<${#tasks[@]}; j++)); do
      if [ "${groups[j]}" = "$i" ]; then args+=("${tasks[j]}"); fi
    done
    log "    incremental: ${#args[@]} jar task(s) in ${projects[i]}"
    "$DEV" gradle "$runtime_name" --project "${projects[i]}" \
      --wrapper "$REPO_ROOT/platform/gradlew" -- --no-build-cache "${args[@]}" \
      "-PplatformPluginApiJar=$platform_plugin_api_jar" \
      "-PplatformRuntimeJar=$platform_runtime_jar" --console=plain >>"$logfile" 2>&1 || return 1
  done
}

# Development hosts may still be loading metadata after the standard gate.
# Count request time too, and stop immediately if the registered JVM exits.
golden_wait_backend() {
  local port="$1" pid="$2" mode="$3" budget=150 start=$SECONDS
  local remaining limit next_log=30
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  if [ "$mode" = development ]; then budget=600; fi
  while (( SECONDS - start < budget )); do
    kill -0 "$pid" 2>/dev/null || { log "backend process $pid exited before readiness"; return 1; }
    remaining=$((budget - SECONDS + start))
    (( remaining > 0 )) || break
    limit=$((remaining < 3 ? remaining : 3))
    if curl --noproxy '*' -fsS -m "$limit" "http://127.0.0.1:$port/actuator/health" 2>/dev/null |
      node -e 'try { if (JSON.parse(require("fs").readFileSync(0,"utf8")).status === "UP") process.exit(0) } catch {} process.exit(1)'; then
      return 0
    fi
    if (( SECONDS - start >= next_log )); then
      log "backend still starting ($((SECONDS - start))s of ${budget}s, pid $pid)"
      next_log=$((next_log+30))
    fi
    remaining=$((budget - SECONDS + start))
    (( remaining > 0 )) || break
    sleep "$((remaining < 3 ? remaining : 3))"
  done
  log "backend readiness timed out after ${budget}s (pid $pid)"
  return 1
}
