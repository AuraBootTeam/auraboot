#!/usr/bin/env bash
# Run against a dedicated migrated OSS PostgreSQL database and local Ollama only.
set -euo pipefail
cd "$(dirname "$0")"
: "${TEST_DATABASE_URL:?Use a disposable OSS database}"
: "${TEST_DATABASE_USERNAME:?Supply the database owner}"
: "${AURA_DSH_MODEL:?Supply an installed tool-capable Ollama model}"
export AURA_DSH_NODE="$(node -p 'process.execPath')"
export AURA_DSH_WORKER="$PWD/worker.mjs"
export AURA_DSH_ENDPOINT="http://127.0.0.1:${AURA_OLLAMA_PORT:-11434}/v1"
npm test
probe=0
node evaluate.mjs || probe=$?
cd ../platform
./gradlew :platform-app:integrationTest --rerun --tests '*DshGovernanceIT' --tests '*DurableToolExecutionRecoveryIT'
exit "$probe"
