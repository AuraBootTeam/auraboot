#!/usr/bin/env bash
# pnpm exports package scripts as npm_package_scripts_* in unrelated processes.
# Keep coverage settings out of the web and BFF process environments.
set -eu
E2E_COVERAGE=1 VITE_PORT=5174 PLAYWRIGHT_BASE_URL=http://localhost:5174 NO_PROXY=localhost npx playwright test tests/e2e/plugin/plugin-all-packages-smoke.spec.ts --project=chromium "$@"
