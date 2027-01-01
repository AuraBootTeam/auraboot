---
type: system-reference
status: active
---

# Rolling Web session key changes

The [Web session module](../../web-admin/app/shared/services/session.ts) reads its configuration when the process loads. React Router signs new cookies with `SESSION_SECRET`. An optional `SESSION_SECRET_SECONDARY` lets the same server read cookies signed with one other key. Both the BFF and compiled server actions use this module. Keep the single-key setup when no change is planned.

When using the production [Web stack launcher](../../scripts/dev/start-web-stack.sh), supply `SESSION_SECRET_FILE` and optionally `SESSION_SECRET_SECONDARY_FILE` as absolute paths to private files. The launcher reads these files at startup and ignores inherited secondary key material. Each file must provide at least 32 characters. Use distinct, randomly generated values. An unavailable secondary file, a short value or a repeated key stops startup. Omit the secondary file to end the overlap. The development fallback requires both variables to be absent and is unavailable in production.

| Phase | Signing key | Additional verification key | Check before moving on |
| --- | --- | --- | --- |
| Initial | A | None | All Web processes share A. |
| Prepare | A | B | Restart every Web process with the new verifier. All processes must accept B before any sign with it. |
| Promote | B | A | Replace one process at a time. Check login, space selection, renewal and identity across processes. |
| Retire | B | None | After old sessions have renewed or expired, restart all processes without A. Remaining cookies signed by A require a new login. |

A request that only reads a cookie does not re-sign it. During rollback keep both verifiers until the generation being removed can expire. If a key must be withdrawn immediately, remove it everywhere and plan for users to log in again. A mounted file change alone does not update a running process.

A retained production stack checks its original files and compiled output before restart. Use a fresh launch to apply a new key set. This change covers Web cookie signatures. Backend JWTs, database revocation, field encryption and HTTPS configuration have separate lifecycles.
