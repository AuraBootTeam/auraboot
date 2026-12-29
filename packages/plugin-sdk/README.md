# @auraboot/plugin-sdk

> AuraBoot Plugin SDK — the contract surface plugin authors program against.

**Status**: 0.x — unstable. APIs may break between minor versions.

## Install

```bash
npm install --ignore-scripts /path/auraboot-dsl-types-0.0.2.tgz \
  /path/auraboot-nav-model-0.0.1.tgz /path/auraboot-plugin-sdk-0.0.1.tgz
```

## Usage

```ts
import { definePlugin } from '@auraboot/plugin-sdk'

export default definePlugin({
  manifest: {
    code: 'my-plugin',
    name: 'My Plugin',
    version: '0.1.0',
    kind: 'oss',
  },
  setup(ctx) {
    ctx.registerNavigationResource({
      key: 'my.page',
      source: 'plugin',
      plugin: 'my-plugin',
      path: '/my-page',
      title: { en: 'My Page', zh: '我的页面' },
      menu: true,
    })
  },
})
```

## What's in here

- `definePlugin(definition)` — type-safe plugin entrypoint
- `PluginManifest` — manifest interface (code, version, kind, dependencies, license, features)
- `PluginContext` — registration APIs available during plugin setup
- `PluginState` — five-state lifecycle (`discovered` / `installed` / `enabled` / `licensed` / `active`)

Run `node scripts/check-plugin-sdk-consumer.mjs` at the OSS root after
`pnpm install --frozen-lockfile`. It packs the three public dependencies, compiles
this example in a temporary application and checks its navigation contribution.
The host owns registration lifetime. When replacing an extension, remove the old
registrations before loading the next version. Test this in the actual host too.

## Stability

Until 1.0, breaking changes happen at minor versions. Pin exact versions in production.

## License

Apache-2.0. See [LICENSE](./LICENSE) for the full text. The package license does not grant AuraBoot trademark rights.
