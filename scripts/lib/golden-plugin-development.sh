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
