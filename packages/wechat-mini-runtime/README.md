# WeChat mini-program infrastructure

Dependency-free CommonJS runtime for native WeChat projects, with separate Node-only verification tools. Product adapters own business endpoints, envelopes, user messages and cache invalidation. This package does not deploy products or provide a business page renderer.

## Consume a pinned copy

```sh
node packages/wechat-mini-runtime/tools/materialize.cjs /absolute/product-checkout
node --test packages/wechat-mini-runtime/tests/*.test.cjs
```

The generator writes `mini-program/vendor/wechat-mini-runtime` and `scripts/vendor/wechat-mini-runtime/{runtime,tools}` with version and SHA-256 receipts. Never edit generated files. Runtime code does not load Node tooling or depend on another checkout. The tools copy excludes the materializer itself.

## Runtime API

```js
const runtime = require('../vendor/wechat-mini-runtime/index');
const logger = runtime.createLogger({ wxApi: wx, namespace: 'product' });
const session = runtime.createSession({ wxApi: wx, tokenKey: 'product_token', invalidate: clearProductCaches });
const request = runtime.createHttp({
  wxApi: wx, session, logger,
  baseUrl: () => runtime.target(config),
  error: code => productError(code),
  decode: decodeProductEnvelope,
});
App({ ...runtime.globalHandlers(logger) });
```

`createHttp` sends W3C `traceparent`. All request lifecycle events carry one traceId, plus the HTTP spanId. No independent requestId is generated. A different response `X-Trace-Id` emits `trace:mismatch`; a missing response header is not proof of server correlation. Each HTTP attempt gets a fresh trace. Trace identifiers use portable random generation for correlation only; they are not credentials, cryptographic nonces or business idempotency keys. An injected random source is available for deterministic testing.

Request options: `anonymous` omits the token; `authRequired` rejects a missing token; `route` supplies a static route template for endpoints with opaque path identifiers; `commit(result)` performs identity rotation atomically before response resolution. Product login/tenant-switch adapters should use commit, rather than rotating tokens in a later Promise continuation.

Session replacement/clear increments a generation and invalidates product caches. Old successful responses, stale 401s and ABA token rotations are rejected with SESSION_CHANGED. Current 401 expires only its own session. There is no automatic retry. Products must retain/reconcile unknown business writes using their own idempotency records.

Logger defaults to metadata and summaries. Both sinks use the same redacted record; raw bodies, credentials, names, contact details and exception messages are excluded. Global handlers keep category and a source filename/line when available. Realtime manager acquisition is lazy and may recover after an earlier unavailable/throwing acquisition. Optional sink failures never crash the application; no remote delivery guarantee is implied. The bounded snapshot is in-memory debug evidence.

`target(config)` requires an explicit HTTP(S) origin and simulator/device target. Device loopback is rejected; deviceHealthVerified must be boolean true following an actual connectivity check. `badge(config, miniRuntime, labels)` displays build/environment/target and uses WeChat's version only for official releases, not trial builds. Localized labels belong to the product.

## Node verification API

`portBusy(port)` checks a real TCP connection to the loopback listener and closes it without sending data. Only `ECONNREFUSED` means absent; timeout, permissions and other transport failures reject. `openDevTools` uses this probe before launching, then independently verifies the connected application identity. Binding the port is not an availability check for reusable dual-stack listeners.

Load `scripts/vendor/wechat-mini-runtime/tools/index.cjs` outside the mini-program runtime:

- `prepareProject({source,out,config,mode,identity,purpose,projectSettings})`: separate owned output, excludes node_modules/tests/golden, fingerprints source, records fixture/real-stack identity. Test purpose rejects production; explicit release-build permits offline release preparation.
  Optional `projectSettings` accepts only an explicit `appid` (`wx` plus 16 lowercase hexadecimal characters) and nonempty `projectname`. Overrides affect only the generated DevTools metadata, are included in the source fingerprint and manifest, and are checked by `readProject`; source files and all other IDE settings remain unchanged. Without overrides, existing metadata and fingerprint behavior are preserved. Supply an authorized test AppID for native verification rather than relying on tourist-mode CLI support. This does not authorize upload or release.
- `readProject(project,{expected,mode})`: validates generated ownership, test purpose, data mode and expected product config before CLI or fixture writes. Release projects cannot be opened by this test driver.
- `openDevTools({automator,cli,project,port,expected,mode})`: validates the independent project, checks login, starts only an unused bridge, observes bounded transport/app startup and verifies identity before returning `{mp,monitor,manifest,capture,close}`. Existing bridges must match the expected project. Only exact known SDK startup gaps are observed; compiler/runtime failures stop immediately. Attach the monitor before product fixtures and close in a finally block.
- `withImpersonatedSession(options, run)` uses the platform test session API on a loopback origin. Pass an administrator session, the target member, a reason, the expected user and tenant, and the product’s `clearSession`, `installSession` and `readIdentity` callbacks. The helper clears prior client state, checks the returned identity before invoking `run`, then ends the issued session and clears client state on success or failure. Products can add identity fields such as supplier and contact. The callback receives the session ID and expiration without receiving the bearer token.
- `preflight({cli,project,port})`: checks project file, bridge port shape and CLI login. It does not terminate occupied ports or establish process ownership.
- `verifyBridge(mp,expectedConfig)`: checks the connected app's miniRuntimeIdentity against origin/runtime/target/version/data mode/source digest. The app must expose that config on launch. A reachable bridge alone is insufficient.
- `waitForPage(mp,route,{monitor})`: waits for the expected top page after a native tap, with a bounded timeout; it does not replace the tap.
- `monitorConsole(mp,{allow})`: listens to console and exception events, bounds both retained lists, retains redacted records and rejects unallowlisted runtime errors through assertClean; expected platform refusals require a narrow explicit allow predicate.
- `captureEvidence(mp,{directory,scenario,identity,mode,monitor})`: captures a screenshot and SHA-256/console/mode manifest. Its verdict is captured and visualReview is pending, not accepted. It calls assertClean after writing failure evidence.

Screenshots may contain real product data and require appropriate evidence access and retention. The console redactor does not modify screenshot pixels. Products retain their existing journey catalog and real-tap assertions.

## Verification boundary

Package unit tests use independent wx callbacks and filesystem fixtures; the startup test also uses an isolated loopback TCP listener. Product fixture-native checks are simulator UI checks. Neither proves real WeChat phone authorization, realtime-log ingestion or BFF/backend trace propagation. Verify those boundaries against an isolated, owned runtime and record them separately.

`MiniTraceHttpIT` separately starts an actual Spring servlet/OTel server and invokes this client over HTTP, both directly and through Express with the production BffProxyService. It checks the actual server span, response header, client lifecycle logs and BFF correlation ID. Run it through an owned `aura gradle` runtime after installing the frozen web-admin dependencies; registered SERVER_PORT/BFF_PORT must be free. No database seed is required. This component test does not load product routes, authenticate a user or prove device transport. Its probe outputs are `platform/build/mini-trace-http-probe.json` and `platform/build/mini-trace-bff-probe.log`.

### Probe-first physical-device preview

`deviceHealthBootstrap: true` explicitly allows packaging an **unverified** `real-stack` HTTPS device preview with `deviceHealthVerified: false`. It does not make `target(config)` accept business requests and is not release/device acceptance. Fixture, loopback, HTTP and pre-verified bootstrap combinations are rejected.

`probeDeviceConnectivity({wxApi, config, path, verify, logger})` performs one anonymous GET from a physical phone, requires the matching response `X-Trace-Id`, and calls a product verifier for runtime identity and health. It returns a receipt without mutating config or reading tokens. DevTools and desktop platforms cannot create this receipt. The product may admit business requests only after accepting the receipt for its unchanged target. Failed probes remain blocked; retry must be an explicit user action. Never prefill a verified flag from a Mac request or an old phone/browser check.

Phone platform values follow the [official WeChat API typings](https://github.com/wechat-miniprogram/api-typings/blob/master/types/wx/lib.wx.api.d.ts) (`ios`, `android`, `ohos`; exclude desktop and `devtools`).

### Explicit binary reads

`responseType: 'arraybuffer'` opts a GET into binary delivery. The client sets WeChat's binary response type and manual redirect policy, requires HTTP200 and an actual ArrayBuffer, and returns `{data, header}` rather than decoding the product JSON envelope. Session-generation checks, current401 expiry,403 rejection, trace correlation and no-retry behavior remain mandatory. Other response types and binary writes are rejected before transport. Products validate their own MIME, signature, name, size, authorized relative route and file lifecycle; this option does not authorize a file or open a document.

The native option shapes follow the [official WeChat API typings](https://github.com/wechat-miniprogram/api-typings/blob/master/types/wx/lib.wx.api.d.ts). Unit callback fixtures do not qualify a physical device or native PDF renderer.
