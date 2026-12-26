#!/usr/bin/env bash
# Run only against a dedicated local CRM stack. Creates leads and opportunities.
set -euo pipefail
cd "$(dirname "$0")"
: "${TEST_DATABASE_URL:?Disposable governance database required}"
: "${TEST_DATABASE_USERNAME:?Supply test database user}"
: "${AURA_CRM_PORT:?Local test CRM backend port required}"
: "${AURA_CRM_TOKEN:?Log in to a disposable CRM tenant first}"
: "${AURA_CRM_JDBC:?CRM verification database required}"
: "${AURA_LIVE_LLM_PROVIDER:?Provider required}"
: "${AURA_LIVE_LLM_MODEL:?Model required}"
: "${AURA_LIVE_LLM_BASE_URL:?Supply the HTTPS chat API root ending in /v1}"
: "${AURA_LIVE_LLM_API_KEY_ENV:?Supply the provider key variable name}"
[[ $AURA_LIVE_LLM_API_KEY_ENV =~ ^[A-Za-z_][A-Za-z_0-9]*$ && -n ${!AURA_LIVE_LLM_API_KEY_ENV:-} ]] || exit 2
[[ $AURA_LIVE_LLM_BASE_URL == https://*/v1 ]] || exit 2
export AURA_DSH_NODE="$(node -p 'process.execPath')" AURA_DSH_WORKER="$PWD/worker.mjs"
export AURA_DSH_MODEL="$AURA_LIVE_LLM_MODEL" AURA_DSH_ENDPOINT="$AURA_LIVE_LLM_BASE_URL"
export AURA_CRM_LIVE=true
mkdir -p .local
AURA_CRM_RECEIPTS="$(mktemp "$PWD/.local/crm-XXXXXXXX")"
export AURA_CRM_RECEIPTS
echo "CRM receipts $AURA_CRM_RECEIPTS"
npm test
status=0
node evaluate.mjs || status=1
(
  cd ../platform
  ./gradlew :platform-app:integrationTest --rerun --tests '*CrmHarnessIT' \
    --tests '*DshGovernanceIT' --tests '*DurableToolExecutionRecoveryIT'
) || status=1
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const rows = readFileSync(process.env.AURA_CRM_RECEIPTS, 'utf8').trim().split('\n').map(line => JSON.parse(line))
for (const engine of ['java', 'dsh', 'control']) {
  const runs = rows.filter(r => r.engine === engine)
  assert.deepEqual(runs.map(r => r.scenario).sort(), ['CONDITIONAL','CONVERT','HOLD','READ','SCORE'])
  assert.ok(runs.every(r => r.passed && (engine === 'control' || r.model === process.env.AURA_LIVE_LLM_MODEL)))
}
assert.equal(new Set(rows.map(r => r.lead)).size, 15)
JS
exit "$status"
