#!/usr/bin/env bash
# Opt-in, mutating local acceptance. See plugins/cli/README.md for fixtures.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
: "${AURA_EVIDENCE_ROOT:?set an unused absolute path}" "${AURA_SKILL_CLIENT:?choose codex or claude}"
: "${AURA_API_URL:?}" "${AURA_TOKEN:?}" "${AURA_TEST_TENANT:?}" "${AURA_TEST_MODEL:?}"
: "${AURA_REPLAY_TOKEN:?}" "${AURA_REPLAY_TENANT:?}" "${AURA_SECOND_TOKEN:?}"
: "${PLAYWRIGHT_BASE_URL:?}" "${PW_STORAGE_DIR:?}"
case "$AURA_SKILL_CLIENT" in codex|claude) ;; *) exit 2 ;; esac
root=$AURA_EVIDENCE_ROOT
[[ "$root" = /* && "$PW_STORAGE_DIR" = /* && -f "$PW_STORAGE_DIR/admin.json" ]]
mkdir "$root"
# Do not export credentials into build, packaging or web test subprocesses.
export -n AURA_TOKEN AURA_REPLAY_TOKEN AURA_SECOND_TOKEN
step() {
  local label=$1 start=$SECONDS rc
  shift
  printf 'Running %s\n' "$label"
  if "$@" >"$root/$label.log" 2>&1; then rc=0; else rc=$?; fi
  printf '%s\t%s\t%s\n' "$label" "$rc" "$((SECONDS-start))" >>"$root/steps.tsv"
  if ((rc)); then printf 'Failed %s. See private log under %s\n' "$label" "$root" >&2; exit "$rc"; fi
}
offline() (
  cd plugins/cli && npm run build && npm test && npm run test:consumer
)
extension() (
  node scripts/check-plugin-sdk-consumer.mjs &&
  node --test scripts/command-input-source-contract.test.mjs &&
  node scripts/check-dsl-actions.mjs
)
delivery() (
  export AURA_TOKEN AURA_REPLAY_TOKEN AURA_EVIDENCE_ROOT="$root/delivery"
  cd web-admin && pnpm exec tsx scripts/test-agent-delivery.mjs
)
mcp() (
  export AURA_TOKEN AURA_SECOND_TOKEN
  cd plugins/cli && npm run test:mcp:live
)
events() (
  cd scripts/ci && python3 -B -m unittest test_open_platform_canary_tools.ReceiverTests
)
integration() (
  export AURA_EVIDENCE_ROOT="$root/integration" PLAYWRIGHT_JSON_OUTPUT_FILE="$root/results.json"
  cd web-admin && pnpm exec playwright test tests/e2e/settings/open-platform.golden.spec.ts \
    --project=chromium --no-deps --workers=1 --retries=0 --reporter=list,json \
    -g 'publishes a real model contract|pins a real NamedQuery|persists resource and query grants' &&
    node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const read = f => JSON.parse(readFileSync(f, 'utf8'));
const { stats } = read(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE);
assert.deepEqual([stats.expected, stats.skipped, stats.unexpected, stats.flaky], [3, 0, 0, 0]);
const sdk = read(process.env.AURA_EVIDENCE_ROOT + '/ui-sdk-consumer/real-backend-results.json');
assert.ok(sdk.executed >= 13 && sdk.passed === sdk.executed);
JS
)
printf 'layout=%s\nnode=%s\n' "$AURA_SKILL_CLIENT" "$(node --version)" >"$root/environment.txt"
git rev-parse HEAD >>"$root/environment.txt" 2>/dev/null || printf 'Source archive\n' >>"$root/environment.txt"
step S01-S04 offline
step S10 extension
step S05-S06-S09 delivery
step S08 mcp
step S07-events events
step S07-sdk integration
printf 'Automated checks passed. Review the screenshots and record agent assistance separately.\n'
