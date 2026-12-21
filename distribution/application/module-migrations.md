# PostgreSQL module migrations

Set `backend.migrationMode` to `per-module` and list unique migration owners in
`backend.migrationSets`, Core first. Build against the selected Artifact Catalog.
The resolved Application Lock records the mode, the ordered migration nodes and
the artifact paths and digests. A manifest without the mode keeps shared-history
collision checks. Do not mix shared and module runners on the same database.

The packaged runner supports a flat directory of UTF-8 versioned SQL per owner.
Versions must be positive numeric components. Only different owners can reuse a
version. Hyphens in owner IDs become underscores in history names. Each module
runs to completion and validates before the next starts. There is no global
transaction spanning migrations. Keep applications and other migrators stopped
during conversion. The advisory lock coordinates participating runners only.

Use Node with node:zlib crc32, PostgreSQL client tools matching the server and
Flyway CLI (tested with 12.8.1). Export PGHOST, PGPORT, PGDATABASE, PGUSER and
PGPASSWORD for a single target with public as the application schema. Verify
the release provenance and use an existing private backup directory.

```sh
export AURA_MIGRATION_BACKUP_DIR=/path/to/private/backup
node "$RELEASE/bin/application/module-migrate.mjs" "$RELEASE" plan
node "$RELEASE/bin/application/module-migrate.mjs" "$RELEASE" migrate
node "$RELEASE/bin/application/module-migrate.mjs" "$RELEASE" plan
```

New databases start at baseline zero. For an old database, preserve
`ab_flyway_schema_history` and all historic scripts unchanged. Each successful
legacy row must map by script, numeric version and checksum to a contiguous
prefix for one owner. The runner creates a custom-format dump and checks its
archive listing before baselining each converted module at its own last applied
version. The immutable old table remains part of subsequent verification.
Reported applied counts include verified legacy rows. The new tables record
the baseline and subsequent SQL only. Core uses a temporary session view on
fresh installations for a historic SQL dependency on the shared history name.

Stop on drift, gaps, ambiguous ownership or unknown nonempty databases.
Investigate the selected lock, database and backup before proceeding. Do not
edit successful SQL, use repair to bypass checks or enable out-of-order execution.
After a transactional rollback, correct the cause, inspect the plan and retry.
If a restore is required, restore the pre-conversion dump into an empty database
with pg_restore --exit-on-error, verify data and use the matching old release.
A readable archive listing alone does not prove recovery.

For the BPM reference application, run the following against an offline local
test template containing all four approval models. The test creates and retains
three disposable databases. It exercises fresh installation, upgrade, repeat,
restore and checksum rejection. Only the disposable restored copy is modified
for drift. The fresh database also tests transactional failure and retry with
an unpublished SQL probe outside the release.

```sh
bash scripts/application/test-module-upgrade.sh "$RELEASE" "$TEST_TEMPLATE" "$NEW_EVIDENCE_DIR"
```
