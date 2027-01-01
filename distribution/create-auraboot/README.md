# create-auraboot

Build a local candidate from the Core checkout with Node 22+, npm and pnpm 9.15.9. Install the CLI build dependencies first with npm ci --ignore-scripts in plugins/cli. Run npm pack here. The pack step builds and bundles the local CLI and its Skills. The generated app pins the Compose configuration and tool archive. The CN option selects the domestic mirror for the same digests.

Run pnpm dlx /absolute/path/to/create-auraboot-0.1.0.tgz my-app --cn. Choose --client codex, --client claude or --client cursor. Use --blank to skip the local plugin scaffold. Use --no-install to inspect the template before installing dependencies. Run pnpm dev in the generated directory. See template/README.md for validation and business changes.

The public pnpm create auraboot command requires a separately approved registry publication. No publication occurs during pack or tests.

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

The pinned trial image may lack installed localization and command metadata needed for reconciliation. First import and verified upgrade are separate checks. Stop if the plan reports an unknown baseline. Use a runtime with matching resource export support for the upgrade exercise. Never replace a live installation with a fresh import. A workflow application also requires the independently installed BPM runtime.
