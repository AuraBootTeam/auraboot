# create-auraboot

Use Node.js 22+, npm, Linux AMD64 containers and Docker Compose v2 with `--wait`. Start in an empty directory in Bash or Zsh (WSL2 on Windows). The local install pins pnpm before Corepack can pick a different version. Check for `9.15.9` before creating the project.

```bash
npm install --prefix .auraboot-tools --ignore-scripts --no-audit --no-fund pnpm@9.15.9
export PATH="$PWD/.auraboot-tools/node_modules/.bin:$PATH"
pnpm --version
pnpm create auraboot my-app
cd my-app
pnpm check
pnpm bundle tickets
pnpm dev
```

Open the printed URL, create an administrator and choose a blank workspace named `Huachen`. Keep this terminal open. Set the same origin for login and import. Replace 3000 if you changed the port. Enter the administrator email and password at the CLI prompts.

```bash
export AURA_API_URL=http://127.0.0.1:3000
pnpm exec aura login --tenant Huachen
pnpm exec aura plugin import plugins/tickets --target "$AURA_API_URL" --dry-run
```

Check the target, workspace and 20 resources before applying to this fresh trial.

```bash
pnpm exec aura plugin import plugins/tickets --target "$AURA_API_URL" --yes
```

Sign out and back in to see Tickets. If you see 401, log in again with the workspace name. Use `pnpm stop` to stop the project and retain data.

## Local builds

Build a local candidate from the Core checkout with Node 22+, npm and pnpm 9.15.9. Install the CLI build dependencies first with npm ci --ignore-scripts in plugins/cli. Run npm pack here. The pack step builds and bundles the local CLI and its Skills. The generated app pins the Compose configuration and tool archive. The CN option selects the domestic mirror for the same digests.

Run pnpm dlx /absolute/path/to/create-auraboot-0.1.1.tgz my-app --cn. Choose --client codex, --client claude or --client cursor. Use --blank to skip the local plugin scaffold. Use --no-install to inspect the template before installing dependencies. Run pnpm dev in the generated directory. See template/README.md for validation and business changes.

No publication occurs during pack or tests.

## Reproduce an application change

Start in an empty generated project created with `--blank`. Use a separate evaluation instance and a business workspace that you own.

```sh
pnpm exec aura plugin init plant --non-interactive --plugin-id com.example.plant --namespace mfg --display-name Plant --plugin-type config --no-sample-model -d plugins/plant
pnpm exec aura dsl scaffold model mfg_order -d plugins/plant --fields 'name:TEXT,customer:TEXT'
pnpm exec aura dsl scaffold model mfg_item -d plugins/plant --fields 'name:TEXT,order:REFERENCE:mfg_order,quantity:INTEGER'
pnpm run check
pnpm run bundle plant
```

The selector uses the bound order name for display and stores its PID. Review labels, grants and menu visibility before importing. Follow the first-import procedure in the generated README. Create one order, select it from an item and save. Reload the item to confirm the association. Test access with a separate read-only account. Business read grants, model read grants and role navigation are independent.

To add a customer lot number, add an optional text field to the item, bind it to the model, update translations and include it in the create and update command inputs. Review the list, form and detail pages. Run page scaffolding only on generated pages without local changes. Raise the plugin version, check, bundle, plan and review the diff. Back up the database and linked assets before applying the reviewed plan. Confirm the same item PID, order and quantity after upgrade.

### Runtime compatibility

Trial revision 1.0.0-3 supports reconciliation of installed localization and command metadata. Older trial images may lack this data. First import and verified upgrade are separate checks. Stop if the plan reports an unknown baseline. Use a runtime with matching resource export support for the upgrade exercise. Never replace a live installation with a fresh import. A workflow application also requires the independently installed BPM runtime.

## Before staging the creator

After the CLI is approved and the versioned Compose files are publicly readable,
verify the exact creator tarball against the CLI SHA-512 integrity from the
reviewed npm staging receipt and the intended trial revision.

~~~sh
export AURA_CLI_ARCHIVE="$DOWNLOADED_CLI_TGZ" AURA_CLI_INTEGRITY="$APPROVED_CLI_INTEGRITY"
npm test
npm pack --pack-destination "$OUTPUT_DIR"
node verify-release.mjs "$CREATOR_TGZ" "$APPROVED_CLI_INTEGRITY" "$TRIAL_REVISION"
~~~

Use the absolute path to the downloaded CLI. Set CREATOR_TGZ to the resulting archive in OUTPUT_DIR. With neither variable set, local development builds the CLI from source. Supplying only one variable fails. Stop on any mismatch. Keep the verified archive and use its digest for the
publication review. Rebuilding requires another verification.
