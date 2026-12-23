#!/usr/bin/env bash
# Explicit local evaluation setup; never clears or replaces existing business data.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
export BACKEND_URL="${BACKEND_URL:-http://localhost:3000}"
export ADMIN_EMAIL="${ADMIN_EMAIL:-admin@auraboot.com}"
if [[ ${1:-} == --with-approval && -z ${ADMIN_PASSWORD:-} ]]; then
  echo 'Set ADMIN_PASSWORD for the initialized local BPM instance.' >&2
  exit 2
fi
export ADMIN_PASSWORD="${ADMIN_PASSWORD:-Test2026x}"
for tool in bash curl python3; do
  command -v "$tool" >/dev/null || { printf 'Install %s before continuing.\n' "$tool" >&2; exit 2; }
done
export DELIVERY_EVIDENCE_ROOT="${DELIVERY_EVIDENCE_ROOT:-$(mktemp -d "${TMPDIR:-/tmp}/auraboot-project-delivery.XXXXXX")}"
python3 - "$BACKEND_URL" <<'PY'
import os, sys, tempfile
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import urlparse
if sys.version_info < (3, 8):
    raise SystemExit('Python 3.8 or later is required.')
url = urlparse(sys.argv[1])
if url.scheme != 'http' or url.hostname not in ('localhost', '127.0.0.1') or url.username or url.password:
    raise SystemExit('Project delivery demo setup only supports your own local HTTP instance.')
# Bootstrap cannot be replayed after it has created the administrator.
if 'DELIVERY_REFERENCE_DATE' in os.environ:
    value = os.environ['DELIVERY_REFERENCE_DATE']
    try:
        day = date.fromisoformat(value)
        if day.isoformat() != value:
            raise ValueError
        # Account for the sample schedule around the reference date.
        day - timedelta(days=90)
        day + timedelta(days=90)
    except (ValueError, OverflowError):
        raise SystemExit('Invalid DELIVERY_REFERENCE_DATE. Use YYYY-MM-DD within the supported schedule range.')
root = Path(os.environ['DELIVERY_EVIDENCE_ROOT'])
try:
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryFile(dir=root):
        pass
except OSError as error:
    raise SystemExit(f'Cannot write DELIVERY_EVIDENCE_ROOT: {error}')
PY
if [[ $# == 0 ]]; then
  export DELIVERY_APPROVAL=0
  AURA_DEMO_REQUIRE_EMPTY=1 bash "$SCRIPT_DIR/quickstart.sh" --project-delivery
elif [[ $# == 1 && $1 == --with-approval ]]; then
  export DELIVERY_APPROVAL=1
else
  echo 'Usage: bash scripts/project-delivery-demo.sh [--with-approval]' >&2
  exit 2
fi
export DELIVERY_BACKEND_URL="$BACKEND_URL"
DELIVERY_NEW_LOCAL_HOME=1 python3 "$PROJECT_ROOT/plugins/project-management/scripts/seed-delivery.py"
