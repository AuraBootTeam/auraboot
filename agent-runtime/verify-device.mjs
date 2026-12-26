import { bridge } from './bridge.mjs'
import { run } from './runtime.mjs'
import { readFile, writeFile, mkdtemp } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
const {
  AURA_CRM_PORT: port,
  AURA_CRM_TOKEN: token,
  AURA_LIVE_LLM_MODEL: model,
  AURA_LIVE_LLM_BASE_URL: endpoint,
  AURA_LIVE_LLM_API_KEY_ENV: keyName,
} = process.env
assert.match(port, /^[0-9]+$/)
assert.ok(
  token && model && process.env[keyName] && endpoint?.startsWith('https://'),
)
const root = await mkdtemp('.local/device-')
const rows = (await readFile(process.argv[2], 'utf8'))
  .trim()
  .split('\n')
  .map((s) => JSON.parse(s))
  .filter((r) => r.engine === 'dsh')
assert.equal(rows.length, 5)
assert.ok(
  rows.every(
    (r) => r.passed && r.model === model && /^[A-Z0-9]{26}$/.test(r.lead),
  ),
)
const content = ['contact,score,status']
for (const row of rows) {
  const resp = await fetch(
    'http://127.0.0.1:' +
      port +
      '/api/dynamic/crm_lead_common_list/' +
      row.lead,
    { headers: { authorization: 'Bearer ' + token } },
  )
  const { data: r } = await resp.json()
  assert.match(r.crm_lead_company, /^AB-[0-9a-f-]+$/)
  assert.match(r.crm_lead_contact_name, /^ORDER[0-9]{6}$/)
  assert.ok([76, 85].includes(Number(r.crm_lead_score)))
  assert.ok(['new', 'converted'].includes(r.crm_lead_status))
  content.push(
    [r.crm_lead_contact_name, r.crm_lead_score, r.crm_lead_status].join(','),
  )
}
const file = root + '/leads.csv',
  digest = (s) => createHash('sha256').update(s).digest('hex')
await writeFile(file, content.join('\n') + '\n', { mode: 0o600 })
const calls = []
const server = await bridge(
  [
    {
      name: 'read_leads_csv',
      description: 'Read authorized CRM leads CSV',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
  ],
  async (name, args) => {
    assert.deepEqual(args, {})
    calls.push(name)
    return { success: true, text: await readFile(file, 'utf8') }
  },
)
try {
  const result = await run({
    home: resolve(root, 'worker'),
    model,
    endpoint,
    apiKey: process.env[keyName],
    prompt:
      '读取授权的线索CSV，筛选仍为new且评分不低于80的联系人。只输出联系人代码，每行一个，不加解释。',
    mcp: server.url,
    onEvent: () => {},
  })
  const expected = content
    .slice(1)
    .filter((s) => s.endsWith(',85,new'))
    .map((s) => s.split(',')[0])
    .sort()
  assert.equal(expected.length, 2)
  assert.equal(result.finishReason, 'completed')
  assert.equal(calls.length, 1)
  const selected = result.finalResponse.trim().split(/\s+/).sort()
  assert.deepEqual(selected, expected)
  const csv =
    content
      .filter((s, i) => !i || selected.includes(s.split(',')[0]))
      .join('\n') + '\n'
  await writeFile(root + '/followup.csv', csv, { mode: 0o600 })
  assert.equal(await readFile(root + '/followup.csv', 'utf8'), csv)
  console.log(
    JSON.stringify({
      root,
      model,
      source: 'CRM detail API',
      rows: rows.length,
      selected: selected.length,
      calls,
      sha256: digest(csv),
      verified: true,
    }),
  )
} finally {
  server.close()
}
