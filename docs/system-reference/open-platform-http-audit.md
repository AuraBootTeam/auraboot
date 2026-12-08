---
type: system-reference
status: active
created: 2026-11-24
---

# Open Platform HTTP audit and navigation

**System Management → Open Platform** contains Applications, API call logs, and Webhook deliveries on the existing settings route. All three entries use the tenant navigation catalog and can be selected independently in **Roles → Visible menus**. Roles using legacy navigation default to all three entries when they have System Management permission. Existing explicit selections remain authoritative. Existing installations receive the menu declarations through the normal `platform-admin` plugin import and product menu catalog refresh.

The Web sidebar reads the authenticated space's menu catalog from `/api/menu/user` and omits the legacy synthetic Platform Management group that the endpoint still supplies for compatibility. Platform administrators enter the platform space through the account menu workspace switcher. Enterprise distributions declare the kernel plugin inventory entry (`/platform/plugins`) in the platform space menu. Application membership, Webhook permissions, and backend plugin lifecycle permissions are checked separately from menu visibility.

## Capture contract

`OpenApiRequestIdFilter` wraps `/api/open/v1/` traffic with bounded request caching and a streaming response tee. The existing authenticator creates the audit row and attaches its trusted row/tenant/installation identity. After the response finishes, the outer filter stores `http_details` against all three identifiers. Unattributable authentication failures retain their existing metadata-only behavior. OAuth token exchange bodies are never captured.

Each body has a separate `captured`, `empty`, `not_captured` or `truncated` state. At most 64 KiB of each raw body is held in request-local memory. Complete JSON is parsed and recursively redacted before persistence. Oversize bodies are marked truncated and have no persisted partial body because partial JSON cannot be reliably redacted. Only JSON objects and arrays are stored; scalar JSON is unstructured and omitted. When a consumed request cannot be safely redacted (malformed, unstructured, unsupported or oversized), an otherwise captured response body is also omitted to prevent exception echo leaks. Unsupported content types, malformed JSON, unread rejected request bodies and incomplete responses explain why content is unavailable. Binary and streaming content is not represented as invented JSON.

Sensitive key names, authorization/cookie headers, known incoming secrets, email addresses and phone numbers are redacted. Only allowlisted HTTP headers are retained. Query parameters use the same redaction policy and an independent bound. Raw cached bytes and credentials are never written to logs or audit storage. Arbitrary opaque business fields are not a substitute for a domain-specific data classification policy; integrations must avoid sending sensitive values under misleading field names.

Flyway adds a nullable JSONB `http_details` column. NULL means the historical record has no capture; migration does not manufacture past payloads. Existing audit retention removes the row and its HTTP details together. Capture does not replay business actions and the response tee forwards original response bytes.

## Query and authorization

`GET /api/open-platform/installations/{installationPid}/audits` retains the list response contract and adds `auditPid` per row. Optional parameters: `requestId` (exact), `status` (exact), `keyword` (literal substring of request ID/path), `method`, `statusClass=all|success|error`, `windowHours=1..720`, `limit=1..200`, `offset=0..10000`, and optional exact `eventId`, `recordPid` and `auditPid` selectors, date bounds and `minDurationMs`. Consumers can use an extra row as a next-page indicator; a subset count is not a total. List queries omit HTTP payloads.

`GET /api/open-platform/installations/{installationPid}/audits/{auditPid}` returns one authorized detail. Summary access retains `canReadOperations`. HTTP detail additionally requires `canManageRuntime`: application owners, maintainers or the existing platform administrator authority. Viewers can inspect summaries but cannot fetch or download bodies. Nonmembers and cross-tenant/cross-installation records cannot resolve through the endpoint. Missing details return 404.

## Webhook operations

The installation delivery list supports keyword and exact delivery, event and request identifiers, subscription, status, time bounds and offset pagination. A detail shows the last outcome, schedule, and attempt history. Attempts are recorded atomically with the worker's lease-guarded result and deleted with their delivery. Historical deliveries can have no attempt history. Replay retains the delivery identifier and appends a new attempt under its replay number. The existing wire body and signing rules apply.

Subscription tests queue only the selected enabled subscription and mark the body and header as a test. They use the normal receiver validation, delivery worker and configured signing. Published model event samples require an authorized business record and cannot be synthesized from the console. Viewer access is limited to summaries and attempt metadata. Reading bodies or performing test and replay actions requires runtime management authority on the exact installation.

The audit outcome endpoint exposes the scoped installed-integration receipt and processing-queue state where available. A recognized business outcome appears after it has been read through the authorized public result endpoint. The operator query does not manufacture a machine identity or execute the customer's result handler. The request-ID link into Webhook is a scoped lookup, and can return an empty result.

## Viewer behavior

Existing application installation **Operations → Call audit** rows expose inline request/response details to runtime managers. The summary read permission does not grant body access. Opening a row fetches the existing authorized detail API; closing it or changing installation/record aborts the request and prevents stale content from rendering. Historical uncaptured bodies remain distinct from empty and over-limit bodies.

`HttpMessageDetails` is the single inline body/header/query presentation shared by installation audits and the existing administration DSL Webhook detail (`/p/webhook/view/{recordPid}`). Legacy Webhook text is adapted to this presentation without claiming it has the inbound capture policy or inventing missing content. The previous standalone `HttpAuditInspector`, expansion/export/cURL viewer and duplicate React Webhook settings page have been removed. Legacy `/settings/webhooks` bookmarks redirect to the existing `/p/webhook` administration menu; its history block consumes the existing Webhook delivery API. The remaining navigation translation hook has no message-rendering implementation.

API call logs are available at `/settings/api-docs?view=calls`, from the sidebar and from application installations. An installation link preselects the application and environment. The log table filters by request ID or API path, time range, method and status, and retrieves the next page from the existing audit API. Expanding a row reveals call metadata and the shared message viewer for runtime managers. Webhook deliveries at `view=webhooks` use the same application and environment selection and load outbound delivery data. The installation Operations panel remains available for cross-channel diagnostics.

Related implementation checks are in `OpenApiHttpCaptureTest`, `OpenPlatformAuditAuthorizationTest`, `PlatformConsoleMenuBootstrapTest`, and `web-admin/tests/e2e/settings/open-platform-navigation.golden.spec.ts`. Earlier standalone-workspace browser evidence is historical, not current UI coverage. Test presence does not imply execution; exact run evidence is reported separately.
