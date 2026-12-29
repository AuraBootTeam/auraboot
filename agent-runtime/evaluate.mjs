import { run } from './runtime.mjs'
import { bridge } from './bridge.mjs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomInt } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

const endpoint = process.env.AURA_DSH_ENDPOINT
const model = process.env.AURA_DSH_MODEL
assert.ok(endpoint && model)
const apiKey = process.env.AURA_LIVE_LLM_API_KEY_ENV
  ? process.env[process.env.AURA_LIVE_LLM_API_KEY_ENV] : 'ollama'
assert.ok(apiKey)
const root = await mkdtemp(join(tmpdir(), 'aura-eval-'))
const begin = performance.now()
let peak = 0
const sample = setInterval(() => {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' })
    .trim().split('\n').map(row => row.trim().split(/\s+/).map(Number))
  const owned = new Set([process.pid])
  for (let n = 0; n < 4; n++) for (const [pid, parent] of rows) if (owned.has(parent)) owned.add(pid)
  peak = Math.max(peak, rows.reduce((sum, [pid,,rss]) => sum + (owned.has(pid) ? rss : 0), 0))
}, 200)

async function probe(profile, value) {
  const home = join(root, profile)
  const file = join(root, 'authorized.csv')
  if (profile === 'device') await writeFile(file, 'reference\n' + value + '\n')
  const name = profile === 'device' ? 'read_csv' : 'lookup_task'
  let calls = 0
  const server = await bridge([{ name, description: 'Read reference. No arguments.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } }], async (_, args) => {
    assert.deepEqual(args, {})
    calls++
    const reference = profile === 'device' ? (await readFile(file, 'utf8')).trim().split('\n')[1] : value
    return { success: true, text: JSON.stringify({ reference }) }
  })
  const events = new Set()
  try {
    const result = await run({ home, model, endpoint, apiKey, mcp: server.url,
      prompt: 'Call mcp__aura__' + name + ' with {} once. Reply with the exact reference returned.',
      onEvent: n => events.add(n.method) })
    const ok = result.finishReason === 'completed' && calls === 1 && result.finalResponse.includes(value) && events.has('session.event') && events.has('session.status')
    console.log(JSON.stringify({ profile, calls, events: [...events], reason: result.finishReason, ok }))
    assert.ok(ok)
    return result.sessionId
  } finally { server.close() }
}

try {
  const results = await Promise.allSettled([probe('device', 'FILE' + randomInt(100000, 999999)),
    probe('headless', 'ORDER' + randomInt(100000, 999999))])
  const passed = results.filter(r => r.status === 'fulfilled')
  console.log(JSON.stringify({ model, concurrent: results.length, passed: passed.length, peakRssKiB: peak,
    elapsedMs: Math.round(performance.now() - begin) }))
  assert.equal(passed.length, results.length)
  assert.notEqual(passed[0].value, passed[1].value)
  await assert.rejects(run({ home: join(root, 'device'), model, endpoint, apiKey,
    sessionId: passed[1].value, prompt: 'Read previous messages' }), /session/i)
} finally {
  clearInterval(sample)
  await rm(root, { recursive: true, force: true })
}
