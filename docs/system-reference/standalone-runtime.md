---
type: system-reference
status: active
---

# Standalone runtime

Existing installations can leave `aura.runtime.topology` unset. The host accepts `local` and
`standalone`. It rejects an unsupported topology or an explicit `aura.runtime.roles` selection
during bean factory processing, before normal singleton startup. Remove the role property entirely
when upgrading. The same check applies to both application modes and both Agent assemblies.
Product filtering and Agent packaging remain independent.

## Host contract

Each Spring application context has one LocalRuntime, exposed through RuntimeAdmission and
RuntimeLifecycle. Identity includes a fresh incarnation and the local API, worker, scheduler and
realtime roles. Roles express eligibility. Feature flags, installed components, tenant checks and
business permissions still apply. Local capability evidence uses a symbolic local identifier
and generation. It cannot attest to installed binary versions or authorize remote work.

- Check REGISTER before dynamic registration. Check START_NEW again at the actual entry point.
- For work without a separate claim, use begin and close its reservation on completion.
- For a durable claim, reserve first and call start after successful claim. If start fails, hand
  back only the unstarted claim using the persisted tenant, task ID and execution token.
- Mark uncertain handbacks unknown. Closing a reservation then preserves the outstanding count.
  Resolve it after domain reconciliation. MAINTAIN_OWNED allows maintenance during drain.
  Ownership still needs an independent check.
- drain closes admission. resume requires all reservations, active work and unknown outcomes
  to clear. Snapshots cover participating entries in this context. No HTTP management endpoint
  or persistent drain flag is installed.

## Integration and limits

TriggerSink dispatches to the existing TaskExecutor. Returning from dispatch gives no durable
occurrence receipt. AsyncTaskDispatcher signals the proxied local worker after commit. Only
tasks covered by existing recovery rules can recover from a lost signal. Login and API rate
limits use separate process-local buckets. SSE connections hold reservations until removal.
The scheduler, automation scans, outbox batches, ingest and plugin registration check local
admission at their integration points. A batch or callback can finish after drain begins.
The host does not stop every scheduled method or fence arbitrary plugin transactions.

SystemConfigKeys.REGISTERED defines business keys accepted by the config service for writes
and initialization. Register extensions before upgrade. Boot properties stay outside this
catalog. Transactional reads bypass the shared cache, and successful writes invalidate it
after commit. Other processes have no push channel here.

To roll back, stop new work, reconcile any running jobs, then restore the previous application
package and settings. This change adds no migration. A local reservation cannot provide
cross-process leases, exactly-once delivery or safe multi-node scheduling.
