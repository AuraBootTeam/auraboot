---
type: system-reference
status: active
---

# OSS Web performance and tracing

This is the code-coupled contract for OSS home/menu/list performance instrumentation. For current production-build measurements and limits, see the [production evidence report](2026-10-15-oss-production-performance-results.md). The [first-round report](2026-10-15-oss-performance-results.md) records historical development-mode measurements. User deployment guides remain on the documentation site.

## Request path and trace ownership

```mermaid
flowchart LR
  D[SSR document span] --> P[Browser ui.page]
  P --> F[Same-origin fetch span]
  F --> V[SSR / Vite proxy]
  V --> B[BFF HTTP client/server]
  B --> A[Java HTTP / service observation]
  A --> S[MyBatis execution observation]
```

The development path includes the Vite HTTP proxy. In the local production measurement mode, a loopback ingress forwards to the existing deployment BFF, which serves the compiled client and SSR handler; the document spans therefore use `auraboot-bff`, and the captured chain has three services. Server-side application reads can also reach Java directly through the existing HTTP client configuration; their parent context is propagated by Undici instrumentation. Service names are `auraboot-web`, `auraboot-ssr`, `auraboot-bff` and `auraboot-platform`.

- `web-admin/instrumentation.server.mjs` loads before the server HTTP/fetch modules, using Node's `--import`. The SDK starts by default, with or without an OTLP endpoint. `dev`, `dev:test`, `dev:web`, `dev:bff`, `start` and the production Docker command include this preloader. Builtin HTTP hooks are activated before ESM entrypoints load, preserving incoming W3C context.
- The root loader injects the active W3C `traceparent` into a document meta tag. The browser SDK starts by default and uses it as the parent of `ui.page`. React Router `.data` fetches open a `ui.navigation` span; same-origin `/api/` and `.data` fetches inject trace headers. Third-party requests are left untouched.
- Java keeps the existing W3C propagation and response `X-Trace-Id` contract. `SqlObservationInterceptor` opens `mybatis.execution` within the active observation scope for MyBatis executor query/update calls.
- `ui.page` ends at window load. It is **not** a business-data-ready metric. The home driver installs a browser-side MutationObserver before navigation and timestamps visible structure, empty inbox, shortcut rows and numeric statistics on an animation frame. Its readiness time is independent of when Playwright reads the mark. It separately checks successful critical API payloads. This controlled DOM-ready marker is not LCP, a paint timestamp, or readiness for every possible widget configuration.
- MyBatis spans contain mapper identity, operation and database system. SQL text, bind values and raw driver exception messages are not recorded by this interceptor. Its fixed failure diagnostic does not replace the exception returned to application code. SQL observation is not JDBC-wide coverage.

## Default tracing and optional remote export

| Variable | Purpose |
| --- | --- |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | Full OTLP HTTP trace URL, e.g. `http://127.0.0.1:4318/v1/traces`; adds Node remote export and configures the Java exporter |
| `MANAGEMENT_TRACING_ENABLED=true` | Java tracing defaults to true in every runtime profile; false is an explicit override |
| `MANAGEMENT_TRACING_SAMPLING_PROBABILITY` | Java root sampling, default `1`; explicitly lower it when accepting incomplete trace coverage |
| `OTEL_TRACES_SAMPLER=parentbased_traceidratio` | Explicit Node root sampler; SDK honors incoming sampled parents |
| `OTEL_TRACES_SAMPLER_ARG=0.1` | Node root ratio; **set this with the sampler** for bounded routine collection (Node SDK's own default is broader) |
| `VITE_OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | Browser exporter URL, exposed to the browser; must be browser-reachable and allow the exact Web origin with CORS |
| `VITE_OTEL_TRACES_SAMPLE_RATE` | Browser root ratio, default `1`; server parent sampling is honored |

`VITE_*` variables are build-time settings for production. Node and Java settings are runtime settings. No browser endpoint means context propagation remains enabled, while browser span export is omitted. Node and Java retain local server spans without requiring a collector; an external collector is optional. Java automatically enables remote export when either the standard OTEL endpoint or Spring OTLP endpoint is configured; otherwise the remote exporter is disabled, preserving local tracing without connection-refused noise. An explicit `management.otlp.tracing.export.enabled` override takes precedence. Do not put collector credentials into `VITE_*` variables. Protect and operate the collector as deployment infrastructure. No third-party collector SaaS is required.

Node and Java write a private JSONL trace index under `AURA_TRACE_LOG_DIR` (default `./logs/traces`), capped at five 10 MiB files per service. Only span identity, parentage, timing, status and whitelisted diagnostic attributes are retained; request bodies, headers, SQL text and automatic instrumentation exception messages are omitted. Pre-sanitized loader exceptions retain their type, message and stack in the local index as well as the original loader log. Local export failure is reported and does not fail a business request. `OTEL_SDK_DISABLED=true` explicitly disables the Node SDK.

The shipped Compose templates enable Java tracing by default and retain backend traces in the existing backend data volume and frontend traces in a dedicated named volume. Replacing containers preserves those volumes; deleting volumes deletes retained evidence. Product-managed local runtimes place both services' trace files under their own evidence directory. Search `traceId` in the JSONL files and then use `request.id` and the loader logs for the original exception.

For a complete sampled diagnostic run, set Java and browser ratios to `1` and Node `OTEL_TRACES_SAMPLER=always_on` before invoking the product launcher. All three settings must match the recorded measurement conditions. Resume state preserves the whitelisted telemetry variables and Redis host; changing a retained source or dependency still fails identity validation.

The SDK integrations follow the upstream [browser setup](https://opentelemetry.io/docs/languages/js/getting-started/browser/) and [OTLP exporter documentation](https://opentelemetry.io/docs/languages/js/exporters/). A native collector with a [file exporter](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/exporter/fileexporter/README.md) is sufficient for local evidence.

## Performance behavior

- Root shell branding/bootstrap/access-policy/token reads start concurrently. Initial entry and route navigation still resolve fresh server identity and permissions.
- Parent/child entry loaders share the `/api/auth/me` in-flight promise through the **per-request React Router context**, including cloned `Request` objects. Separate HTTP requests never share this memo; a failed promise is cleared. No global auth cache or new authorization TTL is introduced.
- `/home` fetches the workbench configuration in its route loader and renders it from loader data. The initial browser mount no longer fetches the same configuration. Widget data still uses the existing real APIs; retry remains available on configuration failure.
- Field permission evaluation resolves role codes only if model fields declare field permissions, and resolves role records in one batch. Restricted fields use the existing evaluator. Models without declarations retain the existing unrestricted policy.
- Subject permission batches without any declarations return the existing visible result without loading effective grants. Batches containing declarations still resolve permissions; this does not imply all real menus use fewer queries.
- JWT subjects are stable user PIDs. The filter calls `UnifiedUserDetailsService.loadUserByPid` once per request instead of trying email, username and PID and then reading the user again. That fresh snapshot includes enabled state and security version; session validity is still checked independently. Login alias resolution retains its existing behavior. No cross-request user cache is added.
- Existing tenant and invalidation boundaries stay in place. No dynamic CRUD result cache, negative permission TTL extension or pagination/count change is introduced.

## Redis and cache boundaries

Redis is optional for this single-node OSS slice. `scripts/oss-golden-stack.sh up <name> --no-redis ...` explicitly supplies an empty Redis host, which disables the existing conditional Redis integrations. Retained resume keeps that choice. This does not switch an explicitly Redis-backed MQ/event/IM deployment into an in-memory distributed system.

The existing default Caffeine manager bounds each cache at 10,000 entries with 30-minute expiry and recorded statistics; the dedicated permission manager has its own shorter policy. Redis is appropriate only when a deployment deliberately needs its shared transport/cache semantics. Adding it does not remove repeated SQL or replace query-plan analysis. Multi-node invalidation consistency is a separate deployment acceptance requirement, not proven by the no-Redis single-node run.

### Active and passive invalidation

| Data | Key / lifetime | Active mechanism | Passive mechanism and limits |
| --- | --- | --- | --- |
| JWT user security state | PID; one fresh database snapshot per request | Next request rereads enabled state/security version; session revocation remains a separate database check | No cross-request TTL or stale-user window is introduced |
| Effective permissions and role/catalog snapshots | Tenant + user/member or role; effective date where applicable | Existing `PermissionCacheEvictionListener` runs after transaction commit for permission-definition, role-grant and membership events, evicts dependent snapshots and bumps the data-access epoch. Rollback does not deliver the after-commit eviction | Caffeine expiry after write: 5 minutes, 5,000 entries per region. Negative results also expire. A TTL bounds a lost event; it is not a substitute for prompt revocation |
| Assembled model definitions | Tenant context + model code; current-version projection | Existing model/field mutation paths evict through the separate `MetaDefinitionCacheService` bean; this avoids self-invocation bypass. Version rollback, save, delete and field-version changes are covered by real-database tests | Caffeine expiry after write: 30 minutes, 10,000 entries per region. This round does not establish metadata rollback/concurrent-repopulation consistency or distributed publication consistency |
| Command definitions and binding projections | Existing command/model cache keys | Existing mutation/publish paths evict command/binding projections; tested with the real database | Default bounded 30-minute manager; not a cache of CRUD results |
| Dynamic list rows/count and row filters | Current request, tenant and live policy | Evaluated on the request path; count reuses that request's row/domain filter | No whole-page cache or row-filter TTL is added |

Expiry is measured from the last write, not extended by every hit. Cache-loader failures propagate; they must not become an allow decision. Repeated misses share the existing Caffeine loader. Concurrent miss collapse is tested, but commit-versus-in-flight-load races across every metadata writer are not proven here.

These event listeners and Caffeine caches are process-local. A multi-node deployment needs an explicit cross-node invalidation transport or version contract and its own revoke/publication tests. Merely enabling Redis does not connect these listeners to every process. Redis remains optional for the verified single-node path.

A page-key list request can still query a missing exact model code before resolving its page schema. The missing `Optional` is not retained as a positive assembled definition. Page schema, category enrichment, contributions and environment reads are separate from the assembled-model cache. Do not add a long-lived negative page/model cache or cache the final composed page without covering create/publish/contribution invalidation and tenant/release identity.

Use authenticated operational metrics for `cache.gets`, `cache.size`, `cache.evictions`, `hikaricp.connections.*`, `http.server.requests` and `mybatis.execution`. Response `X-SQL-Count` counts instrumented synchronous MyBatis executor calls on the request path, not every physical PostgreSQL statement, JdbcTemplate operation or asynchronous database write.

## Reproduce measurements

Start an isolated host-first product stack with the `demo` plugin profile. For production measurements, supply a private file containing a strong session key (at least 32 bytes), then run:

```bash
SESSION_SECRET_FILE="$PRIVATE_SESSION_KEY_FILE" \
  scripts/oss-golden-stack.sh up "$RUNTIME" --slot "$SLOT" \
  --web-mode production --no-redis --plugin-profile demo \
  --workspace-source-root "$FROZEN_WORKSPACE_SOURCE"
```

The launcher builds both client and SSR, uses `NODE_ENV=production`, and refuses missing compiled SSR or a missing/short private session key. It uses the existing `dev:bff` script as a TypeScript process entry, without a watcher or Vite development server, matching the deployment BFF. The local ingress only preserves the runtime's three-listener contract. Resume binds the complete frontend build fingerprint, mode and private-key input fingerprint. Launcher `env` passes the same session key to canonical signed-cookie fixtures without printing the key. This local HTTP fixture does not verify deployed TLS or secure-cookie transport.

Warm it with canonical setup/auth, verify its source/artifact/process identity, and set `PERF_API_BASE`, `PERF_OUTPUT`, `AURABOOT_PASSWORD`. Then use the existing drivers:

```bash
node scripts/performance/seed-api.mjs
node scripts/performance/measure-api.mjs
node scripts/performance/measure-crud.mjs

# Also set PERF_SOURCE_ROOT, PERF_WEB_BASE and an absolute PERF_OUTPUT JSON path.
node scripts/performance/measure-home.mjs

# In web-admin, after evaluating the exact runtime's launcher env:
PERF_EVIDENCE_DIR="$EVIDENCE_DIR" PW_PROFILE=oss PW_WORKERS=1 \
  pnpm exec playwright test -c playwright.performance.config.ts \
  tests/e2e/showcase/oss-performance.spec.ts --project=performance --no-deps --workers=1
```

The performance browser profile is separate from the general OSS full profile because its exact row counts and empty-inbox assumptions require an exclusive fixture. Customer-delivery/BPM browser journeys similarly belong to the registered Enterprise scenario profiles recorded in `oss-scope.json`; moving a spec between profiles does not count as an executed pass.

Use an empty showcase model for seed: the driver refuses to overwrite existing data and creates exactly 1,000 controlled records. The API driver checks 1,000 records once with `countMode=exact`. Timed list reads require 20 records, null totals and correct navigation flags. Without database snapshots the API driver requires an SQL-count header and only reports timings. The CRUD driver creates, edits, reads back and deletes its own records, and requires a 404 after deletion. Failures stop the run; no partial file marked `running` is a completed result.

The home driver requires an empty inbox, visible shortcut rows and pending/urgent counts of zero in the controlled fixture. It excludes the first warmup and records `PERF_SAMPLES` subsequent navigations (default 30, minimum 20), raw browser timestamps, the runner observation time, critical API outcomes, resource/API paths and document trace context. `PERF_BROWSER_CACHE=warm` reuses one browser context; `cold` creates a fresh context for each navigation. Cold context does not flush OS, PostgreSQL or network caches. Use the **same driver**, data, viewport, locale, collector and sampling conditions against immutable before/after sources. Run sequentially without concurrent build/test traffic. Keep tracing-off and tracing-on results separate. The production report records preconditioning and all three planned batches rather than selecting a favorable run. Dev-mode measurements are diagnostics; deployed-network cold loads, Web Vitals and concurrency capacity require separate evidence.

### Isolated runtime budgets

CI runs the budget tests and the production JS graph check. For authenticated runtime gates, set the driver inputs above, supply a private `PERF_STORAGE_STATE`, and point libpq and `PERF_SQL_DATABASE` at the dedicated application database. Enable `pg_stat_statements` and give the measuring account visibility into application statements. Use separate output paths and run serially after seeding.

```bash
export PERF_SQL_DATABASE="$PGDATABASE" PERF_SAMPLES=20
: "${PERF_SQL_DATABASE:?Dedicated fixture database required}"
PERF_OUTPUT="$EVIDENCE_DIR/api.json" node scripts/performance/measure-api.mjs
PERF_HOME_DELIVERY=unified PERF_BROWSER_CACHE=warm PERF_ENFORCE_HOME_BUDGET=1 \
  PERF_OUTPUT="$EVIDENCE_DIR/home.json" node scripts/performance/measure-home.mjs
```

The collector reads database-wide deltas of top-level SELECT and WITH calls without resetting statistics. Raw reads include background jobs. Foreground estimates subtract known polls and advisory locks. Concurrent clients invalidate attribution. The list gate requires one showcase read and zero counts per default request. The home gate counts browser API calls separately from assets and SSR. See `scripts/performance/check-home-budget.mjs` for thresholds.

## Code and evidence map

| Concern | Source |
| --- | --- |
| Home configuration and shell loading | `web-admin/app/root.tsx`, `app/plugins/core-dashboard/pages/home/index.tsx` |
| Per-request identity memo | `web-admin/app/shared/services/userService.ts` |
| Browser and server SDKs | `web-admin/app/shared/observability/browserTracing.ts`, `web-admin/instrumentation.server.mjs` |
| SQL observation | `platform/.../observability/SqlObservationInterceptor.java` |
| Lazy/batched field grants | `platform/.../permission/service/impl/FieldPermissionServiceImpl.java` |
| Subject batches | `platform/.../permission/evaluator/SubjectPermissionEvaluator.java` |
| Redis and local caches | `platform/.../application/config/RedisOptionalConfig.java`, `CacheConfig.java` |
| Reproducible workloads | `scripts/performance/` |
| Real UI transitions | `web-admin/tests/e2e/showcase/oss-performance.spec.ts` |
| Raw samples, linked trace and screenshots | [Production evidence](2026-10-15-oss-production-performance-results.md), [historical dev evidence](2026-10-15-oss-performance-results.md) |

## Runtime branding dependency boundary

`GET /api/runtime/branding` resolves deployment branding and license validation without a backend appearance read. Authentication pages (`/login`, `/admin-login`, `/signup`, `/forgot-password`, `/reset-password`) request `?include=auth-appearance` to fetch current published appearance; authenticated displays and other application routes omit it. The optional backend read has an eight-second timeout, within the root loader's ten-second deadline, and is cancelled when the caller disconnects. Invalid configuration and appearance contracts remain failures.

The shared trace records `runtime.branding.request`, `deployment-config`, `appearance-fetch`, `appearance-validation` and `serialize` stages under the `runtime.branding` prefix. Match the root request ID and trace ID to distinguish local configuration resolution from backend response time and validation. Stage exceptions are sanitized before retention. Success spans are retained even when debug logging is disabled. User-info and space reads also have bounded waits so removing appearance does not leave an unbounded replacement dependency.

## Platform session maintenance and recovery

Authenticated core Web sessions use `SessionMaintenance` and `GET /api/runtime/session-context` independently of React Router revalidation. The endpoint reads fresh `/api/auth/me` and `/api/menu/user`, renews the signed session when due, and returns only user, permissions, preferences and menus. It does not resolve branding, bootstrap, spaces or business loaders. The overall server deadline is eight seconds and the browser deadline is ten seconds. JWTs remain in the HTTP-only signed cookie; responses use `Cache-Control: no-store`.

Visible pages poll every 60 seconds. Focus and visibility changes respect a 15-second minimum; reconnect after an outage can retry immediately. Only one request runs at a time. Hidden tabs defer until visible. Anonymous and impersonated sessions do not use this channel. Unmount aborts the pending request, and responses from an older root-loader generation cannot modify the current session.

A typed `session_context_unavailable` 503, recognized transport failure or offline event preserves the mounted route and unsaved inputs and shows a localized status notice. Recovery merges only the four session slices, preserving unchanged references. There is no whole-route snapshot fallback, background route revalidation, automatic document reload, command replay or draft submission. Unexpected server errors and malformed contracts remain visible errors rather than successful recovery.

An authoritative 401 clears the cookie and immediately removes protected content before returning to login. A 403, removed permission/role, or changed user/tenant removes protected content and shows the localized access-changed gate. Permission gains and current menus update live shell consumers through `useRootLoaderData` and `AuthProvider`. Business APIs continue enforcing fresh server authorization; this channel does not grant access or introduce an authorization cache. Normal route navigation, business refresh and form submission retain their existing behavior.

Local spans `session.context.request`, `identity`, `menus` and `renewal` correlate the browser request, BFF and backend. A transient response includes the failed stage and correlation IDs, and the browser records the first failure per outage. Default local trace retention applies in development and production without requiring a remote collector.

The product diagnostic `scripts/verify-session-maintenance.mjs` validates workbench, DSL list, unsaved form and display through real login and menu entries. Each surface must cover owned backend outage/recovery, browser offline/reconnect, real wall-clock renewal beyond the short fixture JWT lifetime, session withdrawal and role withdrawal. Route/document request counters, mounted-node witnesses and business-write guards make accidental business revalidation falsifiable. Accelerated 24-hour scheduling tests supplement, and do not replace, recorded wall-clock runtime evidence.

## P0-81 through P0-95 · list and form delivery

React Router remains the default web runtime. The server checks page access before emitting a credentialed desktop preload for a plain list URL. A filtered URL or client navigation uses the normal schema loader. The BFF fills a missing timezone for that specific GET from the validated preference. API authorization still runs. A same-path change restricted to keyword, pageNum or pageSize can reuse the shell. Mutations, explicit refreshes and other query keys keep the router decision.

- Start loading list and form renderers alongside metadata. Share code promises only. Reuse initial field and dictionary data within its scope. Batch eligible dictionary reads within one turn.
- Split charts, analysis, column settings and file actions at first use. Keep opened panels mounted. Group common controls and icons. FormDialog remains in the dynamic list graph and is excluded from home.
- Keep draft input local, synchronize the committed query with navigation and snapshot the draft on opening analysis. Reuse column plans within a metadata instance. Seed the virtual viewport before measurement. Mount deferred form sections on first expansion or validation error.
- Emit Brotli quality 4 and gzip variants of JS and CSS from 1 KiB. Ship the complete client directory with its matching server. Production negotiates variants and varies by Accept-Encoding. Identity, range requests and older builds can use the existing static path. The extra files trade disk space for lower Node CPU. Do not cache authenticated HTML, query results or credentials in the asset layer.

### Regression checks

The frontend workflow runs the production gate after the build. It measures unique static JS in the React Router manifest including parents, not total wire bytes. The home limits are 120 files and 500,000 Brotli bytes. The list limits are 175 files and 720,000 bytes. Both variants must decode to the original bytes for emitted assets above the threshold, excluding the separately generated router manifest. The gate also rejects eager feature chunks.

Run the following separate browser gate on a dedicated local production stack with pg_stat_statements, psql access and a private authenticated Playwright state file. Use an empty-inbox Chinese demo administrator and 100,000 showcase rows, including 1,000 PERF baseline records. The initial unfiltered page should contain other records. The exact-count CRUD journey defaults to 1,000 rows. Set `PERF_FIXTURE_SIZE=100000` for the large fixture with 通用物料1 on page one. A bulk fixture must advance the ID sequence before CRUD runs. Never point either workload at a shared database.

```bash
node --test scripts/performance/*.test.mjs
node scripts/performance/check-home-budget.mjs
# Start the isolated production BFF with --import "$REPO/scripts/performance/wire-meter.mjs"
# and the same absolute PERF_WIRE_LOG as the runner. Use a new path on each BFF start.
PERF_WIRE_LOG="$EVIDENCE_DIR/wire.jsonl" PERF_WEB_BASE="$LOCAL_BFF" PERF_STORAGE_STATE="$PRIVATE_ADMIN_STATE" \
  PERF_SQL_DATABASE="$ISOLATED_DATABASE" PERF_OUTPUT="$EVIDENCE_DIR/list.json" \
  PERF_SAMPLES=22 node scripts/performance/measure-list-interactions.mjs
```

A warm server serves a fresh Chromium context per page. Discard one warmup. Require at least 20 complete serial samples. Home uses the workbench marks. List readiness requires 20 rendered rows. Search runs from the Enter keydown to matching text. Page two must have distinct identities and returning to page one must restore them. The 100-row operation verifies the API page size and waits for visible virtual rows 0 and 12. The DOM durations exclude the extra observation windows used for duplicate request and commit detection. They do not measure INP.

| Scenario | DOM P95 ceiling (ms) | Requests per sample | Foreground reads P95 | React commits per sample |
| --- | ---: | ---: | ---: | ---: |
| Home | 250 | ≤135 | ≤8 | — |
| List | 300 | ≤190 | ≤15 | — |
| Search, next, previous (each) | 100 | 1 | ≤4 | ≤5 |
| Switch to 100 | 100 | 1 | ≤4 | ≤4 |
| First create form | 150 | ≤20 | ≤5 | — |

The list target remains 250 ms. The dedicated regression ceiling allows for host variance. Each list operation requires one model read without COUNT. Missing instrumentation, HTTP errors and missing samples fail the run. Keep runtime results separate from the CI bundle gate. Review foreground SQL alongside raw reads and background polls in the sample file.

The per-sample downstream ceilings are 760,000 B for home, 1,050,000 B for list and 60,000 B for create. Require a single successful form initialization API, editable name, quantity, price and submit controls, and no foreground writes. Keep the 850 ms follow-up window for late work. Keep the raw cancellation count. An aborted create-route fetch requires exactly one successful server response, one matching browser request with HTTP 200, a nonempty decoder chunk, observed end of stream and an editable form. Any other cancellation fails. The probe wraps the existing reader without cloning or consuming a second copy. A router implementation change may require updating the probe. The runner observes commits through the React development hook and total task duration through CDP. These measurements include test instrumentation.

The isolated HTTP/1 meter counts bytes written by the BFF socket including HTTP framing and compressed bodies. It separates Chromium responses (including icons and worker traffic) from Node loopbacks. This excludes TLS, TCP and open streams. Playwright counts initiated requests, including a notification stream. Totals need not agree. Never preload this probe on a shared service. Its exclusive log contains timing and category only. PostgreSQL counters cover top-level statements on a dedicated database. They retain raw reads, DML calls, named worker estimates and query IDs. WITH statements are grouped with reads, including writable CTEs. The foreground estimate cannot prove the absence of writes by itself. Check the command path, persisted records, application traces and the SQL fingerprints together. A statistics reset or eviction invalidates the window.

### Shell, metadata and form boundaries

React Router remains the default renderer and owns document hydration and navigation. The Node BFF owns cookies, proxy policy and SSR composition. Spring owns session validity, identity, tenant resolution, menu decisions, field masks and data scopes. Direct data requests must pass their own access checks. A cached field definition never grants access. The root loader may retain its shell on a filter change or a same-model list-to-create transition. A custom path, detail, edit, submission, or identity change must preserve the route-specific checks. Keep router data streams out of service-worker cache lookup.

Home and dynamic pages use the authenticated shell. Dashboard readers get the requested workbench widgets. A missing dashboard grant still permits authorized menu navigation. For list and create, page-initial returns the authorized definition with only the relevant settings or form metadata. A new unsaved record has no live row to refresh. The sync listener must still handle a reloadable model registered later. Recents must never record an unsaved create path. The application dialog host is deferred and page-local embeddings share the same listener contract.

The server checks a locale hint against the current tenant's resolved immutable dictionary on every shell request. Replacement, eviction or a different instance causes a full response. Node retains at most eight candidates, with no user, role, page decision or dashboard cached in them. Compact document encoding requires a matching client build. A missing or invalid browser dictionary must recover from the full response.

Keep business rows, exact totals, search results and random pagination anchors outside the metadata cache. Default list reads use the next-row probe. Request an exact total explicitly when needed. PostgreSQL remains the default search path. Evaluate Elasticsearch separately for relevance and complex discovery with explicit authorization, indexing lag and deletion semantics. No search service is required by this deployment.

### Create and shell verification on a 100,000-row PostgreSQL fixture

The historical M0 rerun and the merged P0-95 run used client hints to count bytes. The newer socket meter also includes browser requests without those hints. Use the request and SQL columns across runs. Compare wire bytes only with the same meter. SQL columns below are median estimated foreground reads. A list visit also writes one recent visit. New forms have no foreground writes.

| Scenario | M0 requests / reads | P0-95 requests / reads | Candidate requests / reads | Candidate HTTP bytes P95 |
| --- | ---: | ---: | ---: | ---: |
| Cold home | 228 / 139 | 129 / 6 | 106 / 6 | 721,882 |
| Cold list | 311 / 216 | 182 / 12 | 149 / 12 | 937,190 |
| Search | 3 / 84 | 1 / 3 | 1 / 3 | 1,757 |
| Next page | 3 / 84 | 1 / 3 | 1 / 3 | 1,764 |
| Switch to 100 rows | 3 / 84 | 1 / 3 | 1 / 3 | 3,790 |
| First create | 49 / 159 | 30 / 32 | 18 / 4 | 56,390 |

The 22 measured cold contexts per route on 28133f2d6 followed one warmup. DOM P95 was 466 ms for home and 485 ms for the list. Both exceeded the dedicated limits on the shared host. Search, next, previous, switch to 100 and create measured 76, 79.3, 45.2, 52.2 and 111.7 ms respectively. One create request reported a browser abort with decoder EOF and successful initialization. Keep the latency failure visible when reviewing structural savings. A separate 50-pair direct Spring control reduced the repeated list shell from 293,775 to 43,194 decoded bytes with a valid dictionary hint. The fixed HTML control excludes SSR, authentication and upstream calls. Independent P95 values cannot be subtracted to derive component cost.

A subsequent lower-load 22-sample run on the same artifacts passed the unchanged gate with home/list/create P95 of 193.4/185.5/85.5 ms, 7/12/4 estimated reads at P95 and no canceled fetches. The earlier window included concurrent diagnostic reads. In 24 interleaved pairs against e20649bb2 on separate clones, median create traffic fell from 197,663.5 to 56,389.5 bytes and route data from 86,221.5 to 653 bytes. Create DOM P95 fell from 228.8 to 112.9 ms. Home and list P95 changed from 271.2 to 245.4 ms and from 482.7 to 358.1 ms. Keep the paired comparison separate from the dedicated gate. Twenty warm navigations measured median home/list response sizes of 23,554/91,633 bytes. Reload interrupts the prior document's event stream and, on the list, a collection request.

Two independent Spring processes shared the test database. Revoking one session preserved the other. Removing the current tenant role reduced permission codes from 443 to 5 on both instances and both rejected menu access with 403. Restoring the role restored access. Changing the role in a different tenant left the current tenant unchanged.

The production entry graph contains 90 home files (444,050 compressed bytes) and 134 list files (631,807 compressed bytes). These graph budgets exclude document, icons, API traffic and late imports. Keep CSS and locale variants in the deployed artifact checks. Shared input components and shell fragments are grouped by lifetime. Defer dialog hosts, heavy controls and optional panels until needed.

The form resolver owns a weak map per mounted form and input set. Changing the model, fields, translator or locale replaces it. Visibility, permissions and errors are evaluated live. Synthetic coverage exercises 100 and 300 field descriptors, 50 and 100 column lists, and hidden detail blocks. It does not establish browser P95 for those sizes. In 30 list/create/back cycles, listeners stabilized at 534 and retained heap moved from about 14 to 15 MB after collection. Repeat the loop for suspected retention.

On the isolated clone, disabling an already authenticated account rejected shell, menu and identity reads. Restoring the account permitted access. Session revocation invalidated the prior token. Menu order changes and restoration appeared on the following reads. A foreign dictionary hint returned a complete dictionary. Keep transactional, generation and tenant tests alongside these checks.

The report preparation poll performs one nonlocking existence check when capacity is available. The original claim transaction enforces concurrency limits and lease ownership. In a 30-second idle window the report and advisory-lock query group fell from 360 calls to 57. Other workers retain independent retry and scheduling rules. Never suppress those tasks to improve foreground measurements.

### Historical paired experiment

P0-93 versus P0-95 on the isolated 100k fixture, before integrating subsequent main changes. Each version used 22 cold contexts per route and 24 interactions per operation. Fixed reads replayed previously captured responses while Node rendered live. The real run used Spring Boot. Durations below are DOM P95 in milliseconds.

| Upstream | Home | List | Search | Switch to 100 |
| --- | ---: | ---: | ---: | ---: |
| Fixed | 155.8 → 133.0 | 227.1 → 209.4 | 29.7 → 24.1 | 22.6 → 19.6 |
| Real | 164.7 → 155.7 | 297.0 → 244.5 | 55.2 → 52.7 | 46.2 → 43.5 |

Search commits fell from six to five and pagination from six to four. Median Node CPU over the real asset window fell from 206.8 to 66.9 ms for home and 246.0 to 99.7 ms for list. Browser document TTFB did not consistently improve. Do not infer an SSR speedup from the asset CPU reduction.

Earlier paired checkpoints used independent runs on the same fixture. Compare within a row only. Host load, cache state and observation windows varied across rounds.

| Checkpoint | Before → after | Trade-off |
| --- | --- | --- |
| P0-81 | Warm response-to-DOM P95 314.4 → 28.3 ms | Renderer code starts earlier. Request count stayed flat. |
| P0-82/83 | Cold list JS requests 311 → 259. Compressed JS bodies 1,463,521 → 830,548 bytes | Charts and file actions fetch code on demand. |
| P0-84/86 | First byte to page-initial start P95 206.6 → 1.8 ms. List requests 266 → 199 | Median foreground reads changed from 11 to 12. |
| P0-89/90 | Cold list requests 199 → 181. List P95 215.4 → 204.4 ms | Home P95 142.8 → 151.0 ms in the same comparison. |
| P0-91–93 | Search and page-size requests 2 → 1 each. First form DOM P95 528.6 → 197.9 ms | First section expansion P95 4.4 → 30.1 ms. Page-size P95 44.7 → 59.3 ms led to P0-94. |

Compressed JS body counts use the proxy measurements. Browser Resource Timing alone returned zero for some preloaded modules. Preserve original sample scope when comparing reports. The optional template lookup on opening the list overflow menu can return HTTP 404 on a stack without the report-template service. Checking the import dialog and CSV download does not validate template publishing.

### Integration verification

The production frontend on f3b7f82f3 plus this series ran against frozen Spring Boot ecd5ab791. The first 22 samples failed the dedicated gate. List P95 was 349.5 ms with 18 estimated foreground reads, and one page-size sample recorded five commits. The shared host had concurrent jobs. A separate 40-sample run with stricter fixture and response assertions passed the unchanged thresholds. This is evidence of variance, not proof that load alone explains the outliers.

| Extended run | Home | List | Search | Switch to 100 |
| --- | ---: | ---: | ---: | ---: |
| DOM P95 (ms) | 151.7 | 215.7 | 28.4 | 28.1 |
| Request P95 | 129 | 182 | 1 | 1 |
| Estimated foreground reads P95 | 7 | 14 | 3 | 3 |

The exact-count and persisted CRUD journey ran separately on the isolated 1,000-row fixture. Both Playwright cases passed, covering PERF-01 through PERF-13 including anonymous access. The browser figures above precede the separate main report update in 1be1d5f14.

## Wide lists and large forms (P0-125 through P0-141)

### List rendering

ListTable keeps the header and logical column widths intact. For an overflowing
flat table with at least 30 data columns and a measured container, the body
renders visible cells plus a buffer. Horizontal updates use a 480 px step and
400 px of overscan per side. Spanning cells preserve skipped widths. Pinned,
editable, wrapping and object columns remain mounted. This keeps an active
editor and its draft alive when the viewport moves. Printing restores the full
grid. Cards, grouped lists, trees and expandable rows use their regular rendering
paths. Vertical virtualization has a separate threshold. Summary calculations
still use the full data set available to the table.

### Form startup and isolation

Authenticated create and edit documents can preload the credentialed form
page-initial GET. The schema loader remains responsible for access checks, stale
response rejection and applying metadata. The BFF uses the validated timezone
cookie when native preload cannot supply a header. An explicit header wins.
Only the client form entry imports the control loader map. Keep its registration
side effects in the package metadata. The schema selects concrete controls.

The admin profile starts its renderer and prepares eligible built-ins from
authorized metadata for the matching model. Preparation stops waiting when
either the controls or renderer finish. Conditional fields and plugin controls
load on demand. Concurrent lookups share module work, with failed requests
removed for retry. User input, permission decisions and record values never
belong in the module cache. File preview and inline reference creation load on
open. Hidden, disabled or read-only fields cannot initiate reference creation.

Controlled forms keep a stable event callback that uses the latest committed
runtime. Only audited scalar controls with literal options can omit the live
record from render inputs. Expressions, custom validation and dependencies keep
the live context. A weak index keyed by immutable schema blocks stores
dependency paths. The active runtime applies linkage and clears dependent
values. Forms without computed fields avoid publishing redundant empty results.
Stacked built-ins omit a redundant container. All visible fields remain mounted.

### Regression gates and measurement limits

Frontend CI runs the following gates from the repository root after the
production build. The static graph includes shared modules and the route
manifest, counted once per page and compressed at Brotli quality 4.

| Route | File ceiling | Byte ceiling | Integration files | Integration bytes |
| --- | ---: | ---: | ---: | ---: |
| Home | 80 | 500000 | 62 | 385098 |
| List | 145 | 720000 | 119 | 603568 |
| Create | 85 | 450000 | 69 | 381992 |

The integration build used main 3cfee2380 plus this series. The gate verifies
the create loader map and rejects eager form manifests on home and list. It
checks gzip and Brotli variants against source bytes. Lazy controls, API data
and HTTP headers fall outside these static byte totals.

```sh
node --test scripts/performance/*.test.mjs
node scripts/performance/check-home-budget.mjs
cd web-admin
pnpm exec vitest run ListTable.test formFieldUpdates.test useComputedFields.test ControlledFieldRenderer.test ComponentLoader
```

The normal unit suite includes deterministic work limits. At 900 px width the
50 and 100 column fixtures retain fewer than 22 physical cells per tested row,
including gap cells, while preserving logical spans. A small scroll reuses
existing cells. A runtime attachment must add zero scalar renders to the
initial 100 or 300 field renders. The tests also exercise permission revocation,
disabled and read-only transitions, stale callbacks and slow module loading.

### Historical comparison before integration

P0-136 and P0-137 were measured against P0-135 on the same host. Each real
backend scenario used two alternating batches of 40 fresh Chromium contexts
per build, reversing order in the second batch. The fixture had 100000 rows.
Form display required the first and last input to have layout followed by two
animation frames. A separate check verified the complete control count.

| Scenario | Prior display P95 (ms) | Candidate display P95 (ms) | Prior script P95 (ms) | Candidate script P95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| 100 fields | 204.8 | 221.6 | 73.8 | 71.6 |
| 300 fields | 242.4 | 236.4 | 90.1 | 83.1 |
| Home | 150.3 | 151.1 | 63.6 | 63.9 |
| 50 columns | 239.8 | 235.1 | 93.9 | 93.9 |

The 100-field tail increased in the real run. Replaying only page-initial
in 24 paired visits per form reversed the direction of both display deltas.
Shared host scheduling remains a possible contributor. These samples do not
establish a stable tail improvement. P0-138 was cancelled. Keep wall-clock
comparisons on isolated runners and report request counts and CPU work
alongside them. Do not use these historical timings as shared CI thresholds.

After integrating main, the production frontend ran against the existing
isolated M0 Spring Boot fixture. The authenticated CRUD and anonymous journeys
passed, as did 17 list and form cases. One standard cascade case skipped for
missing dependent fields. The earlier dedicated 300-field fixture exercised
cascade clearing and visibility independently.
