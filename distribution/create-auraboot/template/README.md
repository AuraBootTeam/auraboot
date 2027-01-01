# Local application

Use Node 22+, pnpm 9.15.9 and Docker Compose v2 with --wait and Linux amd64 containers. Run pnpm dev and follow the printed link. The first-run wizard accepts a new administrator and creates an empty workspace or official demo. Keep that password private. Restart from the same directory with pnpm dev. Use pnpm stop to retain volumes. The absolute path identifies this local environment. Moving the directory selects a different project.

The starter plugin lives in plugins/tickets. It is separate from the trial sample data. With --blank, use pnpm exec aura plugin init --help to create your own plugin within plugins/. Run pnpm check and pnpm bundle tickets to validate and package. Keep the lockfiles, tools and plugin definitions under version control. After cloning use pnpm install --frozen-lockfile --ignore-scripts and pnpm run setup.

For the default starter, finish web setup first. Run these commands in the project directory, replacing Huachen with your business workspace name. For a blank project, substitute your plugin directory and review its resource count. Set the same origin for login and import. Replace 3000 if you changed the port. Enter the administrator email and password at the CLI prompts.

```bash
export AURA_API_URL=http://127.0.0.1:3000
pnpm exec aura login --tenant Huachen
pnpm exec aura plugin import plugins/tickets --target "$AURA_API_URL" --dry-run
```

Check the target and workspace. The default Tickets starter has 20 resources. Apply only after review.

```bash
pnpm exec aura plugin import plugins/tickets --target "$AURA_API_URL" --yes
```

Sign out and back in to see Tickets. If you see 401, log in again with the workspace name. Use `pnpm stop` to stop the project and retain data.

For updates, use an authenticated compatible runtime. Set AURA_API_URL to the trial origin, AURA_TENANT_NAME to the business workspace name and AURA_TEST_TENANT to its numeric ID in a private shell. Run `pnpm exec aura login --tenant "$AURA_TENANT_NAME"` with the credentials configured above. Increment plugin version, then run pnpm plan tickets. Back up data, attachments and configuration. Review changes against customer customizations. Once approved, run pnpm apply tickets <approved-plan-digest> followed by pnpm verify tickets. If the endpoint lacks reconciliation support stop here. Never force-import to bypass a conflict. Place required configuration plugins in sibling directories under plugins/. The project resolves declared local dependencies transitively for validation, bundling, planning, applying and verification. Keep compiled handlers and custom React components in their respective backend and frontend builds.

On a host with exhausted default Docker address pools, set AURA_DEV_SUBNET to an assigned unused IPv4 network before starting. Keep the same value and AURABOOT_PORT for future runs. Docker rejects overlapping networks. Do not prune shared networks.
