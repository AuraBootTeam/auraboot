---
type: system-reference
status: active
created: 2026-08-23
updated: 2026-11-29
---

# Reliable Integration Runtime v1

Core owns one reliable cross-domain event runtime. Business plugins own source facts and consumer
effects; they do not copy the dispatcher, receipt, lease, DLQ, or replay tables.

## Public contract

- Java API: `IntegrationEventEnvelope`, `ReliableIntegrationAccessor`, and
  `ReliableEventConsumerExtension` in `platform-plugin-api`. The `ReliableIntegrationDispatcher` port
  provides bounded dispatch for a trusted current tenant, source, and registered event types.
- Envelope version: `1.0`.
- Delivery: at-least-once, with a unique receipt fence on
  `(tenant_id, event_id, consumer_code)`.
- Ordering: events sharing `tenantId + orderingKey` are eligible by ascending `sequence`.
- Source atomicity: `enqueue` fails without an active transaction and writes `ab_outbox` in the
  caller's business transaction.
- Payload snapshot: legal JSON null is preserved. Nested JSON objects and arrays are recursively
  copied into unmodifiable collections, so later caller mutation cannot change the envelope.
- Consumer atomicity: one consumer effect and its `applied` receipt commit in one independent
  transaction. A thrown failure rolls both back.
- Compatibility: legacy rows with `schema_version IS NULL` retain the former JVM-event path.
  New cross-domain contracts must use a stable `.v1` event type and must not use JVM class names.

## Commit-triggered dispatch and recovery

Successful reliable enqueue publishes an application event inside the source transaction.
`ReliableOutboxDispatchListener` handles it only after commit, on the dedicated bounded
`reliableOutboxDispatchExecutor`. This is a Spring transaction listener, not CDC or binlog capture.
Rollback produces no wakeup, and an exact idempotent enqueue that inserts nothing produces no
second wakeup. Changed content under the same event identity fails instead of replacing its envelope.

The executor has one worker and one queued task. Saturation defers the signal without running
business handlers on the accepting thread or turning a committed acceptance into failure. Durable
rows remain recoverable. The existing `sys-outbox-poll` five-second task calls the same worker as a
fallback for missed signals, restart and due retries; a signal is not an alternative receipt or lease.

## Lease, retry, and terminal failure

The dispatcher atomically claims eligible rows with `FOR UPDATE SKIP LOCKED`, a random lease token,
and a 30-second expiry. Completion/failure updates require the exact token and an unexpired lease
using `clock_timestamp()`. Every reliable consumer requires an active, writable independent transaction,
locks its exact current lease before receipt/effect work, and rechecks wall-clock expiry before
marking its receipt applied. Expiry during the callback rolls back its effect and receipt.

Global, tenant-scoped, and internal exact-event claims share the same crash budget. Reclaiming
expired processing increments `retry_count` once; claiming a due pending row does not charge a
second failure. Exhaustion atomically clears ownership, marks the row failed, and writes its durable
DLQ in the same SQL statement. Workers do not invoke consumers for those terminal claim results.
Reconcile uses bounded `FOR UPDATE SKIP LOCKED` recovery, counts each abandoned attempt, and
materializes terminal DLQs in its transaction; it cannot reset the budget by returning a row to pending.
 Retry delay is deterministic bounded exponential backoff from one second
to fifteen minutes. A row that reaches `max_retries` enters `failed` and receives one durable
`ab_integration_dead_letter` row.

Replay is explicit and attributed (`replayed_by`). It resets the original outbox row to `pending`;
it never mutates the envelope or silently retries an open poison event. Reconcile only recovers
expired leases and materializes missing DLQ rows.

## Host-authorized tenant dispatch

`ReliableIntegrationDispatcher.dispatchCurrentTenant(source, eventTypes, limit)` requires a
trusted tenant/user frame, 1–32 registered event types and a batch limit of 1–100. Source/type codes
are canonical, nonblank and bounded to 128 characters. Callers cannot supply a tenant, operator or
lease; host business action authorization must run before invoking this port. It rejects an active
business transaction because claim ownership must commit before independent effects start.

The claim binds the current tenant, exact source and allowed types, excludes unversioned legacy
rows and preserves tenant-local ordering. Its result contains claimed/delivered/failed/lost-lease
counts and terminal public event ids; it exposes no payload or internal numeric ids. Fenced-out
terminal writes are reported as lost leases rather than successful delivery or recorded failures.
Global recovery scans remain the native scheduler's responsibility; committed enqueue also wakes
the worker independently. Reliable JSON floating-point values
are decoded as `BigDecimal`, including non-resource event sources.

## Tenant-admin DLQ operator API

Core exposes the following authenticated tenant-administrator endpoints behind the existing
`/api/admin/**` guard and admin action log:

- `GET /api/admin/reliable-integration/dead-letters` lists tenant-scoped failures and accepts
  `status`, `eventType`, `correlationId`, `pageNum`, and `pageSize` filters. Page size is bounded to
  100.
- `GET /api/admin/reliable-integration/dead-letters/{eventId}` returns the failure, consumer
  receipts, and append-only replay history for one public event id.
- `POST /api/admin/reliable-integration/dead-letters/{eventId}/replay` requires `reason` and
  `expectedReplayCount`. The expected count is an optimistic concurrency fence. An exact retry with
  the same actor, reason, and expected count returns the original replay result without appending a
  second history row; a changed reason, different actor, or otherwise stale request returns conflict
  instead of issuing another delivery attempt.

The public contracts never expose internal numeric ids, payload, or headers. Replay accepts no
replacement payload, so operators can only retry the immutable original envelope. Every successful
replay appends one `ab_integration_dead_letter_replay` row with a ULID record id, tenant, public
event id, correlation id, monotonic attempt, actor PID, mandatory reason, and request timestamp.
Cross-tenant and missing event ids have the same not-found response.

### Audited quarantine

`POST /api/admin/reliable-integration/dead-letters/{eventId}/quarantine` accepts a nonblank
`reason` (at most 512 characters) and nonnegative `expectedReplayCount`. It atomically changes only
an `open` dead letter whose matching tenant/event outbox remains `failed` at that replay count.
The same SQL statement inserts one immutable `ab_integration_dead_letter_quarantine` disposition
with public record PID, tenant/event/correlation, actor PID, reason, replay version and timestamp.
The detail response includes that disposition. The list supports `status=quarantined`.
Inventory return lookup and the pending delivery queue report `quarantined` only for a failed outbox
row with a matching tenant, outbox ID and event ID in quarantine. This is a read projection.
The transport row stays failed and the warehouse issue remains open. Only an applied MES
receipt with a timestamp removes it from the delivery queue. No administrative reason or
operator identity is exposed by these projections.

Quarantine preserves the outbox failure, payload, headers, errors and existing receipts. It does not
send, requeue, delete or manufacture delivery success. Replay of a quarantined failure is rejected,
including a retry of an older replay request. An exact actor/reason/version retry returns the
original disposition without duplicating its audit or metric. Stale or conflicting requests return
409; missing or foreign-tenant events return 404. Concurrent replay/quarantine permits exactly one
state transition. This version has no reactivation endpoint.

Platform operators have a separate quarantine-only control-plane endpoint:
`POST /api/admin/infrastructure/reliable-integration/dead-letters/quarantine`. Its request identifies
the target with public `tenantPid` and `eventId`, plus the same reason/version fence. It requires a
non-impersonated platform execution session and the platform-admin role; a business execution scope
is rejected even for a platform role holder. It does not add cross-tenant payload inspection or
replay. The atomic disposition remains the authoritative audit. Successful requests additionally
use the existing best-effort platform admin-action log to link the target tenant and disposition;
exact retries may have separate access logs but never repeat the disposition.

Health and metrics separate unresolved `openDeadLetters` from `quarantinedDeadLetters` and the
`auraboot_reliable_delivery_quarantined` gauge. Quarantined failures no longer trigger the unresolved
open-DLQ alarm. An aggregate `UP` therefore does not mean that historical failures were delivered.
Keep the additive schema and failed originals during application rollback; never rewrite quarantine
as delivered or automatically reactivate it.

## Procurement to Inventory pilot

The first contract is `procurement.purchase-order.receipt-requested.v1`. Procurement remains the
source owner; Inventory must consume it through its public receipt command and records the runtime
receipt only in the same transaction as the Inventory effect. The reproducible fixture is
[`procurement-inventory-receipt-request.json`](./fixtures/integration-runtime/v1/procurement-inventory-receipt-request.json).

T02 owns the real Procurement producer and Inventory command adapter. T05 consumes the same runtime
for Quality Hold contracts after T04 freezes those event types. Until those PR heads are composed,
the Core pilot proves the runtime contract and PostgreSQL lifecycle, not the assembled business
journey.

## Registered Inventory intake writer authority

The host binds the started PF4J `com.auraboot.inventory` artifact, exact implementation class and registered consumer instance `inventory.public-command-adapter.v1` to the sole purchase event `procurement.purchase-order.receipt-requested.v1` from `procurement`. The body command is a consistency check; it cannot choose a command, plugin, row scope or model authority. Artifact observation retains the existing STARTED/classloader/JAR-drift checks.

For this callback only, the claimed envelope tenant and fixed owner command `inv:receive_source_receipt` authorize create operations on `inv_inbound` and `inv_inbound_line`. Reads are limited to those two models and `inv_warehouse`, `inv_warehouse_location`, `prod_product`, `pe_product`, matching current intake prerequisites. Update, delete, batch claim and cross-owner/foreign-tenant access are rejected. The existing `ALL` row grade is bound to each approved model rather than a null/global target; normal tenant enforcement and exact metadata field-writer guards still run. Other reliable consumers retain their prior behavior and receive no new owner authority.

Model names alone are not authorization. Each scoped access resolves the tenant's current published, non-deleted physical model through `MetaModelMapper`, its effective definition through `MetaModelService`, and its actual plugin owner through `PluginRecordMapper`. Inventory models must belong to `com.auraboot.inventory`; product prerequisite reads retain their actual tenant plugin owner rather than pretending to be Inventory. The effective code/id/version/status/table must agree with the persisted tenant model. The approved intake mappings use the canonical `SystemFieldConstants.generateTableName` (`mt_`) because their manifests do not declare a custom table; nullable persisted table names resolve through that generator. Unknown models, wrong owner/table, virtual sources and foreign/unpublished/non-current definitions fail closed. An immutable per-effect binding captures model id/PID/version/row version/owner/table and is rechecked before and after delegated access, rejecting metadata drift without relaxing the field-writer guard.

Effect and receipt remain in the existing independent transaction. Duplicate receipt claims skip the consumer. The host restores prior identity and command permit state on success/failure; nested unrelated delivery cannot borrow the private owner scope. `InventoryOwnerCommandScopeTest` provides hermetic scope/guard counterexamples, alongside the existing delivery isolation, background accessor, MetaContext and field-writer tests. Assembled PF4J, PostgreSQL delivery and posted receipt lineage require separate native evidence; these tests alone do not prove the Procurement received-quantity consumer or customer ERP contracts.

## Inventory posted-fact enqueue provenance

`inventory.receipt.confirmed.v1` receives host-generated `core.inventory.producer.*` headers and `ab_outbox.command_code=inv:confirm_warehouse_in` only while the host pipeline executes the actual registered Inventory handler instance. The private invocation binds current tenant, permitted `inv_inbound` receipt PID, actual model metadata and started PF4J artifact. Enqueue checks the first observed PF4J caller Class identity, reobserves the artifact and metadata binding, and validates the publisher's deterministic receipt/version UUID and envelope identity. Same-Class unregistered instances, foreign nested callers, missing command scopes and client-supplied reserved headers cannot create this provenance. Other event types receive no new producer authority.

The internal delivery verifier requires the complete persisted envelope, stamp and command to match `ab_outbox`, with the current processing lease still valid. A header alone is not proof; unstamped historical events are not automatically upgraded, and the current JAR cannot attest an older posting artifact. The verifier is prepared for the subsequent fixed Procurement received-quantity consumer; this enqueue slice alone does not implement or validate that consumer. No new business receipt table or public raw-apply endpoint is introduced. Actual PG/PF4J producer invocation, lease/receipt atomicity and physical-table existence remain native admission requirements.

## Validation composition and legacy compatibility

Native PostgreSQL evidence must use an explicitly composed test application. The shared
`TestApplication` excludes unrelated Boot test configurations and other application entry points
from its component scan, and registers its required mapper packages directly. Case-specific
fixtures remain explicit imports. A scheduling mock in an exact-count worker test must not leak
into other applications or be mistaken for evidence that the production scheduler ran.

`OutboxCommitPrimaryPostgresIT` is an explicit owned-local PostgreSQL profile, enabled with
`OUTBOX_COMMIT_PRIMARY_PG_IT=true` and a fresh `OUTBOX_COMMIT_PRIMARY_SCHEMA_PREFIX`.
The runtime/database/connection guards and separate JDBC credential variables are mandatory.
It creates retained private schemas from the current queue tables, uses private identity sequences,
and compares the existing public queue facts before and after. The opt-in Gradle test task cannot
reuse a cached result. Real Spring transactions, mapper SQL, commit listener, bounded executor,
claims, consumer receipts and the production worker participate; no scheduled scanner is registered.
Cases cover commit visibility, rollback, exact/conflicting replay, consumer-effect rollback and due
recovery, missing signals and saturation. External plugin discovery and unused legacy webhooks are
controlled boundaries; the transactional consumer is a test effect. This scope does not attest
installed HTTP, customer PF4J consumers, the running application's scheduler or external ERP.

The unversioned JVM-event path remains a compatibility contract: a committed `OutboxWriter`
event preserves its public event ID, tenant, payload and result through publication; a subsequent
poll does not republish a delivered row. PostgreSQL delivery tests, synthetic PF4J JAR discovery
and business-plugin admission remain separate evidence scopes. Passing one does not attest the
others or every external ERP contract.

## Observability and rollback

Micrometer counter `auraboot_integration_events_total{outcome=...}` exposes enqueue, claim, receipt,
duplicate suppression, retry, DLQ, replay, lease recovery, delivery, and lost-fence outcomes. The
`commit_dispatch_started`, `commit_dispatch_failed` and `commit_dispatch_deferred` outcomes
distinguish committed wakeups, worker failures and bounded-executor deferral. The
`reliableIntegration` health contributor is DOWN for expired leases, open DLQ rows, or an
undelivered backlog older than five minutes.

Rollback is additive: stop new v1 producers, drain or replay pending rows, then revert consumers.
Do not drop the receipt/DLQ data during rollback; it is the audit and idempotency record.

The registered `procurement.confirmed-receipt-counter.v1` delivery has a separate host-private
`pr:consume_confirmed_inventory_receipt` authority. It requires the persisted Inventory producer
stamp, the complete matching outbox envelope and the current delivery lease before and after
access. The authority does not grant general update: it permits only `pr_purchase_order_line`
CAS on an event-qualified target, comparing its server-read `row_version`, with exactly one
submitted field, `pr_pol_received_qty`. The framework advances the version itself. The current
row must belong to this tenant, be collaboration-managed, and retain the actual Procurement
metadata owner/storage binding. Ordinary update/create/delete, other records, extra patch fields,
non-version CAS, non-increasing quantity and quantity above ordered are rejected. Existing field
and managed-record writer checks still execute. The consumer must independently verify the
original immutable Procurement request and full line lineage before computing the quantity;
this scope does not replace those business checks. Ordinary non-collaboration PR initialization
and its received-quantity default remain unchanged.

`OutboxEventMapper.claimKnownEvent` is an internal exact tenant/event lease claim for controlled
owned-event delivery. It retains the global claim's due-pending/expired-processing conditions,
tenant-local ordering predecessor check and `FOR UPDATE SKIP LOCKED`, with a fixed one-row cap.
Both selection and update bind the two identity parameters. It never changes event content,
producer headers or command authority, and does not replace the global dispatcher. The lease
claim must commit independently before a consumer's `REQUIRES_NEW` effect transaction starts;
holding that same outbox row lock in an outer transaction would self-block the inner delivery.
The annotation/BoundSql contract tests are not PostgreSQL lease or ordering acceptance.

The trusted receipt counter closes the lease-check/receipt-commit race by locking the exact
`tenant_id/event_id/lease_token` processing outbox row with `lease_until > clock_timestamp() FOR UPDATE`
inside its independent T01 effect transaction. It requires an active Spring transaction,
checks the complete persisted envelope both before and after acquiring the row lock, and
holds the lock through effect and receipt commit. Missing or replaced leases reject before
plugin work. Per-access and post-effect envelope/metadata verification remains in place.
All reliable consumers now acquire this lease lock in the common delivery executor; the receipt
counter retains its additional owner/provenance checks. Native two-transaction
verification must prove that a competing exact claim skips the held row, and that a lease replaced
before lock acquisition causes rollback with no plugin effect or applied receipt. The separate
lease-claim transaction must already have committed; an outer held row lock followed by this
`REQUIRES_NEW` delivery is explicitly forbidden.

The fixed Inventory handler/intake consumer and Procurement receipt counter use a host-discovered
instance proof. PF4J's current Spring factory creates fresh objects on repeated enumeration;
re-enumerating and comparing with a registry-cached object is not a registration proof. The
existing AuraPluginManager discovery methods record only returned applicable extensions in a
weak **identity** ledger, bound to the actual implementation Class, current STARTED wrapper,
classloader and observed JAR artifact. Read-only lookup cannot register an object. Arbitrary
same-Class instances (including objects with permissive equals/hashCode) have no proof. Plugin
lifecycle changes invalidate prior discovery; unload/reload and changed physical artifacts fail
closed. Other extension types and the global factory's creation semantics remain unchanged.
Real PF4J factory tests with synthetic local JARs prove this primitive, not full business PG/Auth
or Inventory/Procurement artifact admission.

The receipt counter's five PR reads (`pr_purchase_order`, `pr_purchase_order_line`,
`pr_purchase_receipt`, `pr_purchase_receipt_line`, `pr_inventory_operation_request`) require
the exact `com.auraboot.procurement` owner declared by the canonical Procurement manifest
and models. No prefix grants ownership. Ambiguous, deleted, unpublished or mismatched effective
metadata cannot authorize these reads. Product reads retain their actual legitimate owners;
this change does not require product models to belong to Procurement. Standalone counterexamples
cover wrong PR ownership and invalid current definitions; assembled tenant metadata and PG
permission acceptance still require native verification.

## Transactional command replay retention

`IdempotencyService.claimScopedIdempotency` keeps its existing 24-hour policy.
`claimRetainedScopedIdempotency(key, operation, canonicalPayload, tenantId)` requests a claim
without automatic expiry. Both require an active transaction and a trusted non-null tenant; the
retained entry point rejects blank keys and operations. Its default interface implementation throws
`UnsupportedOperationException`, so older providers cannot silently downgrade to finite retention.

The implementation reuses the tenant/request unique fence, canonical JSON hash, transactional
ownership and stored completion outcome in `ab_idempotency_record`. Retained rows use PostgreSQL
`'infinity'::timestamptz` in the existing `expires_at` column and survive ordinary expiry cleanup.
A retained claimant does not delete or upgrade existing finite claims, including expired rows.
Use a dedicated operation namespace. Rollback leaves no committed claim; a concurrent claimant
waits for the unique fence and observes the original committed outcome. Changed intent conflicts.

A replay key is not authorization. Callers must authorize the current actor and target resource
before returning a cached outcome, bind server-derived actor/resource context into canonical intent,
and keep raw credentials out of keys and stored outcomes. Callers own retention and privacy policy;
the internal expiry marker is not a business deadline. This API does not authorize carts or change
event receipts, subscriber policy or physical inventory.

## Installed integration machine data authority

Installed command identity and command permits do not substitute for machine data authority.
The verified command configuration may declare `handlerParams.installedMachineData` as a finite
map keyed by model code. Each model declares explicit `read`, `create`, and/or `update` field
arrays; `read` must include `pid` and every writable field. Wildcards, physical deletion,
unknown actions, and malformed contracts are rejected. An absent contract grants no machine
model access. Installation bindings and inbound payloads cannot supply this contract.

The host checks tenant, application, and installation against the authenticated machine before
opening a lexical read scope. Mutations additionally require the verified command and handler,
its published permit, an explicit model/action/field declaration, and an exact target and physical
row version for updates. Related writes still require the handler's existing lineage authorization.
Each related or root operation reloads the authorized record version before the native CAS; this
supports multiple operations in one transaction without reusing the first operation's old version.
The reliable consumer reconstructs the same machine principal after verifying the original durable
receipt and envelope. Neither path clears machine context or impersonates a human member.

For completed receipts with a retained valid request PID, the current authenticated provider may
declare exact process-only read additions through `completedReceiptProcessReadAdditions()`
(whole new read-only models) or `completedReceiptProcessReadFieldAdditions()` (fields appended
to an existing nonempty model read grant). The host reconstructs that single declared predecessor
and requires the original complete command digest to match. Model/field declarations are finite,
artifact-pinned, disjoint and non-wildcard; missing fields, duplicate read entries, empty predecessors
and malformed declarations do not create compatibility. Existing create/update/delete grants,
accept/result commands, other reads/settings, installation binding and request content remain pinned.
The compatibility path may query the original result or return the original acceptance only; it never
reruns processing or migrates accepting, accepted, failed or malformed receipts. A read repair is not
authorization to rewrite historical data, and its actual native receipt replay requires separate evidence.

## Installed retained original file reads

Installed commands remove the general `FileAccessor`. A command may explicitly opt in with
`handlerParams.installedFileReadAuthorization: true` and implement
`CommandHandlerExtension.authorizeInstalledFileRead`. The conservative default denies every
relation. This is a read capability for finalized, retention-locked business originals, and does
not grant upload, attachment changes, retention mutations, deletion, or access to human intrinsic
publication artifacts. The boolean must exist in the verified server command configuration;
payloads and installation bindings cannot activate it.

The bridge requires the managed machine required-reference scope, verified command and handler,
installation identity, original thread, and the handler's declared JDBC read isolation. It is bound
to the original synchronized connection holders and transaction synchronization lifetime. An
independent/replaced transaction, a replaced machine scope, another invocation, or the end of the
handler invalidates the accessor and closes its still-open streams. At most 64 streams may remain
open concurrently; rejected opens are closed, and one close failure does not skip other streams.
Read, bulk read, skip and stream
transfer entry points retain that lifetime check and recheck every previously authorized relation
purpose before each operation. Relation facts stay in the same repeatable-read snapshot; a business
lease clock may expire while the file is open. Closing an escaped stream remains possible.
Result queries may receive the same guarded read capability without acquiring a writer context.
Their data accessor remains read-only.

For each describe/open/relationship check, Core requires an exact public file PID, current tenant,
active finalized retained file, and between one and 256 unique current file relations. Every
relation must name an active current tenant record whose exact scalar field contains that PID.
The field must be readable in the existing finite `installedMachineData` contract; the contract
must also expose the record PID and tenant needed for validation. Current record reads use the
host model's deletion semantics: hard-delete dynamic models have no soft-delete column; when a
`deleted_flag` marker is exposed it must be exactly `false`. File and file-relation entities
always require their physical deletion markers to be `false`. The handler
must authorize **all** relations through the new callback before any file bytes or metadata are
returned. A readable sibling, ownership, or one permitted relation cannot override a denied one.
Storage paths and internal numeric file IDs are never accepted.

The callback receives authenticated binding/command identity, business input, and host-loaded
relation facts plus the current machine-scoped record reader. Business handlers must resolve and
validate their exact input lineage and current purpose authorization; caller authorization flags
are not proof. This host bridge does not itself validate source provenance, input locks, build
leases, or deployment qualification. Consumers keep their original byte/digest/relationship
validators and must provide real-stack happy-path and denial evidence for their actual purpose.

## Completed delivery read evolution

`completedReceiptReadEvolution()` defaults to an empty list. The exact current provider may declare
at most four ordered configuration evolutions, newest first. Each removes only explicitly named
fields from existing finite read arrays in the accept/process/result commands, or the exact current
provider's newly added result-original contract flag. Empty/replaced read grants, arbitrary settings,
write grants, permissions, handlers and bindings cannot be removed by this contract. The host
reconstructs only the ordered historical prefixes, not combinations of possible removals, and
checks their full registration/command fingerprints. Discovery pins the current registration,
provider plugin and loaded artifact digest.

Only a receipt whose delivery state is `completed` and whose request PID is valid can use these
predecessors for a current result query or idempotent replay. Current installation grants, binding
identity and the returned root still apply. A completed delivery is not proof of a completed build:
the result query reads the current business state. The host neither rewrites historical receipts nor
reexecutes accept/process commands. Unfinished delivery requires the separate explicit recovery
protocol; read compatibility never migrates an accepted request.

Original byte output requires the current command configuration and exact current provider digest.
A historical completed-query predecessor cannot authorize a newly introduced binary capability.

## Explicit installed original responses

A provider defaults to no binary result surface. Its optional `originalResultContract()` declares
one versioned contract, an exact bounded selector-key/type map (public PID or stable name), and an
original size budget no larger than 1 GiB. The registry verifies the same current registration,
provider plugin and loaded artifact digest. Only that source's exact GET route is published:
`/api/open/v1/event-sources/{source}/events/{externalEventId}/originals/{contractId}`.
It retains the source's installation scope. Duplicate selector values, unknown keys, arbitrary file
identities/paths/URLs, ranges and undeclared contracts do not select a file.

The service revalidates the current installation/grant, persisted receipt, binding, provider and
current command fingerprints (without completed-query predecessor compatibility), then executes the original result command to prove the exact receipt root
before any response bytes. Within the same repeatable-read transaction it runs that current
result query with a host-owned `InstalledOriginalTransfer` capability. Its command must declare
`handlerParams.installedOriginalResultContract` equal to the provider's current contract ID and
retain the existing installed file-reader opt-in and finite fields. The binary request is an
immutable server invocation fact; it does not broaden the ordinary result payload or process
target contract. A plugin receives only typed request facts and `write(Original)`, never a servlet,
output stream, arbitrary sink or escaped input stream. It must resolve the requested original from
its frozen business root under its live purpose/lease. The descriptor's record PID must equal the
receipt root; current exact metadata and the existing all-relations file authorization still apply.

Copying runs inside the handler/file-purpose lexical scope with fixed 64 KiB buffers, enforcing
exact length and raw SHA-256. Truncation, trailing bytes, digest mismatch, purpose expiry, callback
denial and client failure close the source stream. The final block (at most 64 KiB) stays in
host-owned memory until all command/result/root checks succeed and the transaction commits.
Only the synchronous `afterCommit` callback emits and flushes that block; rollback or an earlier
failure discards and zeroes it. No open stream or read capability survives HandlerPhase. This
prevents a later rejection from leaving a falsely complete `Content-Length` body.

The host controls attachment filename, content type, exact `Content-Length`, `Content-Digest` and
`Cache-Control: no-store`. A failure before commitment resets headers for the normal error
boundary. Once committed, the response is closed as a failed/truncated transfer, logged and marked
`transferStatus: failed` in the business audit; JSON cannot replace partial binary content. Attachment responses never become audit body copies, including JSON originals; only their bounded metadata/status is persisted. Clients
must reject a short/wrong-digest body and independently validate the business format/Git identity.
The generic response is transport and scoped authorization, not repository-origin authority,
compatibility, build, deployment or full-product qualification. Explicit predecessor receipt rules
remain in effect; this capability does not migrate old unfinished work or relax configuration hashes.

## Managed installation binding lookup

An installed provider may choose `handlerParams.installedIntegration.bindingLookup`
instead of inline `bindings`; the two modes are mutually exclusive. Existing inline
configuration, command hashes and receipt comparisons retain their previous behavior.
The lookup declaration has version `1`, `modelCode`, `applicationField`,
`installationField`, `revisionField`, `statusField`, a finite `allowedStatuses` array,
`recordPidParameter`, and a `referenceReadFields` map. It is server-owned metadata,
never an inbound payload resolver. Delegated human actor registrations cannot use it.

The provider-owned current published physical command-managed model must expose
immutable controlled application, installation and independent binding-revision
fields. Selected storage must be fixed, nonvirtual, nonsystem and unaliased by any
physical field or JSON host column. A readonly SDK query is constrained to the
verified application, installation and allowed status, and must return exactly one
current tenant record with a valid public PID and positive physical/binding versions.
Missing retained projections are rejected; lookup never repairs or backfills data.

`referenceReadFields` grants only validated canonical required-reference edges and
target identity fields on current published models owned by the same provider.
Managed invocation explicitly enables machine required-reference closure; ordinary
and inline machine invocations remain disabled, including under an outer enabled
scope. Every dependency still needs its own model, field and row decision through
the original read path. Returned PID, tenant and original constraints are rechecked;
missing/masked constraint fields fail closed. Temporary widened authority cannot
prove the original restricted read. Existing cycle, depth and candidate budgets stay
in force, and the same bounded root predicate governs data/count/cursor reads.

Component evidence does not establish a native provider workflow: actual OAuth,
installed configuration, SDK predicates, outbox delivery and revocation need their
original real-stack runner evidence at the exact frozen source/artifact version.

The required-read query adapter recognizes only the explicit machine closure scope:
it delegates to the bounded guard with machine constraints rather than adding the
human fallback deny-all predicate. Other unadapted SQL entry points and
`baseRowFilter` retain machine deny-all behavior. Missing decisions, nonmatching
root rows and legacy scopes remain denied; this adapter is not a general machine
query permission grant.

## Optional tenant-installed integrations

`ReliableIntegrationAccessor.isPluginInstalled(tenantId, pluginId)` is a read-only selection
check inside the event transaction. The tenant must match the host context. It reads the
explicit tenant installation identity, including retired records; globally loaded JARs are
not a selection signal. Only a missing identity returns false. Installed/enabled identities
return true; disabled, failed, retired, unknown states and lookup failures throw. The default
SPI implementation throws on older hosts rather than implicitly opting out.

A producer adapter may omit an optional derived effect only when the owner has never been
installed in that tenant. Once selected, missing consumers and processing failures retain
normal reliable delivery/receipt rollback and retry behavior. This check does not authorize
writes, broaden model scopes or retroactively enqueue facts produced before selection.

## Explicit recovery of failed accepted receipts

`GET /api/admin/open-platform/installations/{installation}/event-sources/{source}/events/{event}/recovery`
returns a payload-free recovery plan for one tenant-scoped accepted receipt with a failed outbox and open dead letter.
The current installation, scope, provider, command and machine-data declarations must still be trusted.
The stored original envelope and binding must match their receipt hashes exactly.

A tenant administrator can submit that exact plan plus a nonblank `reason` to `POST` on the same route.
The decision includes `requestPid`, `envelopeSha256`, `bindingSha256`,
`previousCommandSha256`, `previousProviderSha256`, `commandSha256`, `providerSha256`
and `expectedReplayCount`. Tenant and operator identity come exclusively from the authenticated context.
The transaction locks the outbox, compare-and-swaps the accepted receipt's command/provider hashes,
and appends an audit row to `ab_installed_integration_recovery`. Audit failure rolls back the change.
It does not modify the original event, payload, binding, request PID, delivery state or business records,
and does not enqueue work. Use the existing attributed dead-letter replay operation after authorization.

An identical decision by the same operator returns the same audit result, including after completion.
A changed reason/operator, stale replay version or fingerprint, revoked grant, altered envelope/binding,
foreign tenant or completed receipt without an existing matching decision cannot authorize recovery.
Ordinary ingress, consumption and result reads retain their strict fingerprint checks.
This is an internal operator surface; public provider protocols are unchanged.

`InstalledIntegrationRecoveryServiceTest` covers trust, stale decisions and exact retries.
`InstalledIntegrationRecoveryPersistenceIT` uses real PostgreSQL mappers, transactions and concurrent
operators to prove audit rollback and serialization. Its provider/command metadata are controlled fixtures;
HTTP role admission and actual provider business effects require target-runtime verification separately.

The main-line recovery schema is installed by migration `20261123203000`.
A copy of a test database that has already applied `20261121140000` needs a
reviewed migration payload retaining the original applied SQL bytes. The forward
migration checks that exact successful ledger entry and preserves the existing
table and audit rows. Use the existing reviewed-history process for unapplied
migrations that precede the copy's installed tip. Keep Flyway validation enabled
and use the ordinary main-line payload for fresh installs and current main upgrades.


## Installed generated original writer (default off)

`handlerParams.installedOriginalWriteContract` may name the exact contract returned by
`CommandHandlerExtension.installedOriginalWriteContract()`. Existing handlers return no contract
and deny `authorizeInstalledOriginalWrite`. Payloads cannot enable the capability. This is a
Java SPI for a verified, rooted **process** invocation; it adds no HTTP upload endpoint, scheduler,
worker, source-origin attestation, build completion or deployment authority.

`InstalledOriginalWriter` consumes and closes one bounded input stream and returns public record/file
identities with the original SHA-256 and size. Its contract declares one model, distinct file/digest/size
fields, the exact set of scalar metadata fields, a per-original limit of at most 1 GiB, and at most
16 fresh output records per invocation, with distinct physical-original keys. System identities and existing file references cannot be supplied.
`storeShared` consumes one new original and creates a bounded ordered set of fresh records sharing
that host-created file PID. All records use the same declared model/file/digest/size contract, with
distinct complete scalar metadata. Every record purpose is checked before I/O and again at each
mutation boundary; no caller can add an alias to an existing file. The record budget is shared with
ordinary `store` calls, and actual iteration is bounded even for a caller-defined list. A failed
record or relation marks the original physical transaction for rollback. Older host implementations
deny multi-record calls through the default SPI method and close their unconsumed input.
The host preloads at most 64 KiB into memory for existing header/content validation, then reserves the
private storage key durably before consuming the remaining source. It creates no disk spool. Originals
within that prefix are length/SHA-checked before storage; larger originals are streamed once into the
reserved private key. Before publishing file metadata, the host requires the provider to consume the
exact declared length/SHA and verifies original EOF, including providers that read only the advertised
length. Extra/truncated bytes, zero progress and premature close fail with no file/record publication.
The outer writer closes its source once on success or failure. It does not expose storage paths or
materialize large originals as `byte[]`. Suggested names and media types remain strictly bounded. The verified
writer contract admits generated-original size; ordinary HTTP multipart size limits remain unchanged.
Both paths keep the existing filename/content-type validation.

The writer requires the verified installation, original handler, machine required-reference scope,
thread, rooted command permit and original synchronized writable physical connection holders.
The declared and physical isolation must be REPEATABLE_READ or SERIALIZABLE; READ_COMMITTED cannot
borrow snapshot root facts.
Impersonation, read-only/query invocations, replaced transactions and escaped capabilities deny.
Root facts share one physical repeatable-read frame and refresh at prefix validation, storage, record-create and
relation boundaries. Before and after input/storage operations it invokes the handler's current original-write purpose
against the server-loaded root. Business handlers must bind that purpose to their precise live lease,
frozen inputs/output declaration and final CAS; the host does not infer these facts from metadata.

The host alone persists a new tenant-owned file with the installation actor (`created_by=0`) and
retention lock, creates the related record through the existing installed machine model/field grants,
verifies its returned native identity/owner/fields, and links only this fresh file to this fresh record.
This witness is separate from ordinary human attachment creation. `InstalledFileReadAccessor` remains
read-only and `CommandTargetFileAccessorFactory` still excludes installed-machine invocations.

Before provider I/O, the host independently commits the durable reservation described below and
registers the completion hook. Recovery reads the physical PostgreSQL outcome: only an aborted owner
with no file references may reclaim the new private key. Unknown outcomes preserve the reservation;
provider cleanup failures remain pending. Recovery is no longer dependent on a log-only hook.
A crash before reservation has only bounded process memory to discard; the former unjournaled disk
spool has been removed. Once provider I/O starts, its durable reservation survives a lost completion
hook. Failure marks only the same thread's still-bound original physical connection holders while
the captured synchronization lifetime remains active. Expired capabilities, replacement holders and
later unrelated transactions are not marked. This storage contract still requires real business
terminal-CAS and full output-set qualification before a whole-journey zero-orphan claim. No global pruning, background retry or age-based deletion is introduced.

Component contracts and filesystem compensation have targeted evidence in the existing Orbit/BOM
journey report. Real installed HTTP/multipart intake, PostgreSQL terminal-CAS compensation, business
output-set registration and the current Jenkins build are separate, still-required qualifications.
The existing Orbit build accept-phase legacy writes cannot opt into this rooted process capability:
completion has moved to its authenticated durable process boundary, but business intake/output-set
and terminal-CAS qualification must precede enabling the writer. Do not weaken its root checks.


## Installed persisted process input (default off)

`handlerParams.installedRequestDataAuthorization: true` opts a process command into
`InstalledIntegrationRequestData`. The host freezes the original persisted envelope only after
installed receipt/envelope verification. It retains the command's exact `{requestPid}` payload and
root target; event metadata, query results and accept payloads do not gain this capability.
An absent or false policy leaves it unavailable, and payload fields cannot enable it.

The lexical reader requires the verified rooted process, original handler, installation actor,
managed machine required-reference scope and original synchronized physical transaction.
Every read reloads the tenant-owned root and asks `authorizeInstalledRequestData`; existing
handlers deny by default. Identity changes, queries, unrooted accept commands, missing originals,
foreign roots and escaped readers deny. Returned data is deeply immutable and carries no authority.
Business handlers must validate the exact original input, current worker/lease and permitted action.
This read capability does not confer file creation, related writes or a new upload endpoint.

A completed-read evolution can declare only the process read settings
`installedRequestDataAuthorization` and `installedFileReadAuthorization`. Historical fingerprint
derivation removes each only when its current value is boolean true. It may remove explicitly
named process-only read models together with their exact targetModels entries only when those
model grants contain solely a nonempty valid read array. Existing fields use exact read-field
additions. Create/update/delete grants, unrelated targets, unknown settings, write contracts and
bindings remain fingerprinted; the existing bounded predecessor chain is unchanged.

The service dispatch contract preserves `{requestPid}` while passing the verified original input.
Disconnecting the envelope from this dispatch is rejected by the focused service test. These
collaborator contracts are separate from target-runtime HTTP/PostgreSQL business qualification.


## Durable compensation contract for installed originals

Generated originals require a durable reservation before any provider upload. Each reservation binds
one host-created file PID and its private `installed-original-<filePid>` storage key to the tenant,
installation, business root, contract/output key, expected size/SHA, physical PostgreSQL transaction
ID, cluster system identifier, database OID, provider type and qualified storage namespace.
Ordinary upload keys cannot enter this namespace. Reservation and relation-witness updates commit
independently of the producing snapshot transaction; they do not reference uncommitted rows by FK.
A missing reservation service, database permission or qualified namespace denies before upload.

Recovery is an explicit bounded operation, with no startup repair, timer, scheduler or retry loop.
Jenkins remains the external scheduling authority. It rechecks the original cluster/database and
storage namespace, then uses PostgreSQL `pg_xact_status(xid8)` rather than age, connection loss or
a caller's claimed transaction outcome. In-progress/prepared and unknown/discarded outcomes retain
the reservation. A committed transaction is never a storage deletion candidate. Its exact retained
file and every declared relation witness must match before the reservation is acknowledged as retained; mismatches
remain visible for review. Only an aborted owner transaction with no file identity/key references
may reclaim its newly allocated key. Provider deletion failure leaves durable pending work.
Migration `V20261129220000` adds an ordered bounded JSON witness set and backfills existing
single-relation reservations. The original three witness columns retain the first relation for
compatibility and must agree with that set. Duplicate/oversized witnesses deny; missing, malformed
or mismatched committed witnesses require review and never permit deletion. The frozen earlier
reservation migration is unchanged. A shared original still has one reservation, transaction owner,
private storage key and physical upload; all its relations are checked after commit, while rollback
reclaims the one physical object only after file references are absent.
The journal retains terminal outcomes and forbids key reuse. Concurrent recovery must serialize
per reservation, and provider/DB identity drift must not redirect deletion to another resource.

The normal after-completion hook requests the same durable recovery; losing that hook does not
lose the reservation. This contract must be qualified with real PostgreSQL commit/rollback,
connection-loss recovery, unknown outcome preservation, namespace mismatch, cleanup failure and
concurrent reconciliation. It is separate from machine HTTP intake and business output-set/CAS
qualification. Current implementation and evidence status remain in the paired Orbit report.

Reference: https://www.postgresql.org/docs/17/functions-info.html (transaction ID/status functions).

The local provider qualifies an existing nonsymlink physical root using its path and directory file
identity. Recovery only unlinks the exact private key and never prunes directories. On systems offering
`SecureDirectoryStream`, deletion is relative to the verified directory handle. Other systems verify
namespace identity before and after deletion and require the lifecycle to prevent root rebinding
during the operation; this does not claim atomic protection against privileged OS renames. Providers
without an explicit namespace/deletion contract reject generated-original admission while ordinary
upload behavior stays available. No public recovery endpoint or Jenkins maintenance adapter is
provided by this internal service. Linux-specific qualification and actual business output-set/terminal-CAS
recovery remain requirements before the original writer can be enabled for business completion.

### Installed original submission

An installed provider can declare an input contract on its registered process handler. The current published process command must declare the same `installedOriginalInputContract` and its separately approved `installedOriginalWriteContract`. The access token uses the installed source's scope. The generic JSON acceptance endpoint rejects submissions for an input-enabled process.

Send a POST with `Content-Type: application/octet-stream` to `/api/open/v1/event-sources/{source}/original-submissions/{contract}`. The body begins with a four-byte big-endian length and an exact UTF-8 installed event envelope of at most 64 KiB. It continues with the concatenated whole originals in the order declared by `data.originals`. Each entry supplies `key`, `filename`, `mediaType`, `sizeBytes` and `sha256`. The Idempotency-Key must equal the event id. An unchanged replay supplies the same envelope and whole originals.

After authenticated acceptance, the host verifies the exact original set, lengths and digests in bounded blocks. The process can reopen approved originals through `InstalledOriginalInput` during the transaction. Acceptance, processing, business result and completion receipt share the existing synchronous transaction. The temporary files are removed on normal completion and handled failures. Durable file creation and compensation remain the responsibility of the installed original writer. Recovery of temporary input directories after abrupt host termination requires a separate host reconciliation path.
