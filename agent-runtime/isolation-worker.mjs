// Linux test process. Its namespace contains only loopback, private tmpfs and read-only code.
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { networkInterfaces } from 'node:os'
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { openWorker } from './runtime.mjs'
import { bridge } from './bridge.mjs'

assert.deepEqual(Object.keys(networkInterfaces()), ['lo'])
const inputs = createInterface({ input: process.stdin })[Symbol.asyncIterator]()
const send = (data) => process.stdout.write(JSON.stringify(data) + '\n')
const next = async () => JSON.parse((await inputs.next()).value)
const { scope, model } = await next()
const ownerFile = (await mkdtemp('/tmp/scope-')) + '/owner'
await writeFile(ownerFile, scope, { flag: 'wx', mode: 0o600 })
const key = randomUUID()
const server = createServer(async (req, res) => {
  try {
    assert.equal(req.url, '/v1/chat/completions')
    assert.equal(req.headers.authorization, 'Bearer ' + key)
    let data = ''
    req.setEncoding('utf8')
    for await (const chunk of req) data += chunk
    send({ kind: 'model', body: JSON.parse(data) })
    const response = await next()
    res.writeHead(response.status, { 'Content-Type': 'text/event-stream' })
    res.end(response.body)
  } catch {
    res.writeHead(500).end()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const mcp = await bridge(
  [
    {
      name: 'catalog_count',
      description:
        'Count tools visible to the current login and return the per-request reference.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
  ],
  async (_, input) => {
    assert.deepEqual(input, {})
    send({ kind: 'catalog' })
    return { text: JSON.stringify(await next()), success: true }
  },
)
async function rssKiB() {
  let sum = 0
  for (const pid of (await readdir('/proc')).filter((p) => /^\d+$/.test(p))) {
    const stat = await readFile('/proc/' + pid + '/status', 'utf8').catch(
      () => '',
    )
    sum += Number(stat.match(/VmRSS:\s*(\d+)/)?.[1] ?? 0)
  }
  return sum
}
const worker = await openWorker({
  scope,
  home: '/tmp/worker',
  model,
  apiKey: key,
  endpoint: 'http://127.0.0.1:' + server.address().port + '/v1',
  mcp: mcp.url,
})
try {
  await assert.rejects(
    worker.turn({ scope: scope + '-foreign', prompt: 'read' }),
    /mismatch/,
  )
  send({
    kind: 'ready',
    network: 'loopback',
    namespace: (await readFile('/proc/self/status', 'utf8')).match(
      /NSpid:.*/,
    )?.[0],
  })
  for (;;) {
    const request = await next()
    if (request.kind === 'close') break
    assert.equal(await readFile(ownerFile, 'utf8'), scope)
    const result = await worker.turn({
      scope,
      prompt:
        '只调用目录统计工具一次。回答本次 reference 原文、total 数字及 contact 原文（若为 DENIED 请照写）。不要猜测。',
      onEvent: () => {},
    })
    assert.equal(result.finishReason, 'completed')
    send({
      kind: 'result',
      answer: result.finalResponse,
      session: result.sessionId,
      rssKiB: await rssKiB(),
    })
  }
} finally {
  await worker.close()
  mcp.close()
  server.close()
  process.stdin.destroy()
}
