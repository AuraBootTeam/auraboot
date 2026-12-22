# Optional approval access

The platform exposes the authenticated approval UI contract through
`WorkflowCapabilityRegistry`. A provider implements `approval.access.v1`. The
server supplies the tenant, actor and action. Request bodies are nested inputs.
The HTTP interface does not forward arbitrary operation names.

| Request | Use |
|---|---|
| GET /api/approval-access | Discover availability and the actor's catalog, execute and manage permissions. |
| GET /api/approval-access/catalog | List deployed keys and titles visible to a workflow reader. |
| GET /api/approval-access/current?instance=… | Resolve a single unambiguous pending task for the signed-in actor. An empty result does not imply approval. |
| POST /api/approval-access/templates/{command} | Manage the starter-review template through create, inspect, deploy, undeploy, remove, start and approve. |

The template adapter is intentionally limited to generated report application
keys. The provider owns the process XML. It checks permissions, key and PID
and checks the starter and business key before self-review. A self-review is
only for an application draft. It never publishes or posts business data.

Use the owning business endpoint for entry operations. Report entries retain
the request receipt, revision check, bound instance, decision and posting gate.
An external terminal process state cannot authorize posting. When the provider
is absent, ordinary reports and local review still work. Retain existing
workflow bindings and block workflow transitions until access returns.

## Release verification

Run the report dataset Playwright suite with an isolated PostgreSQL database,
a real admin session and the order fixture. Use the Web origin for authenticated
writes. Keep the browser state and database credentials outside the repository.

- Core only, set REPORT_CORE_ONLY_TEST=1 and select FE01, FE02, FE03, FE06 and EM01.
- Combined release, set REPORT_BLUEPRINT_TEST=1 and select FE06, FE09 and AP01.
- REPORT_BUDGET_SAMPLE=1 selects the three-column materials budget for the
  native order model. Also run FE06 with the original order fixture.
- To exercise downtime, select the FE06 provider downtime case. Keep a unique
  REPORT_RECOVERY_FILE outside the checkout. Run REPORT_RECOVERY_STEP=seed
  on the joint package, offline with the provider absent and recover with
  the provider restored. Stop the old server before switching. Reuse the same
  test database, credentials and encryption keys. Do not initialize it again
  or run a shared-history migrator on a converted database.
- Run the product ownership tests and the BPM model acceptance suite against
  the combined release. Retain the lock identities with the UI evidence.
