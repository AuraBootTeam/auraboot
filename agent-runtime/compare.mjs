// Opt-in live comparison. No general HTTP proxy, model-supplied URLs or production tenant.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes, createHash } from 'node:crypto'
import { readFile, appendFile, mkdtemp, rm } from 'node:fs/promises'
import { resolve } from 'node:path'

import { inventory } from './inventory.mjs'
import { bridge } from './bridge.mjs'
import { openWorker } from './runtime.mjs'

const env = process.env
const users = JSON.parse(await readFile(env.AURA_COMPARE_USERS, 'utf8'))
const { admin } = users
const snapshots = new Map()
assert.match(env.AURA_CRM_PORT, /^[0-9]+$/)
const url = 'http://127.0.0.1:' + env.AURA_CRM_PORT + '/api/'
const model = env.AURA_LIVE_LLM_MODEL
const root = await mkdtemp(resolve('.local/compare-'))
const hints = ['lead', 'contact', 'account', 'opportunity']
const random = () => randomBytes(6).toString('hex')
const receipts = env.AURA_COMPARE_LOG
async function record(value) {
  await appendFile(receipts, JSON.stringify(value) + '\n', { mode: 0o600 })
}
async function api(user, path, payload) {
  const r = await fetch(url + path, {
    method: payload ? 'POST' : 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + user.token,
    },
    body: payload ? JSON.stringify(payload) : undefined,
  })
  if (!r.ok) return { code: String(r.status) }
  return await r.json()
}
const detail = (u, m, id) => api(u, 'dynamic/crm_' + m + '_common_list/' + id)
const command = (u, c, id, payload = {}) =>
  api(u, 'meta/commands/execute/crm:' + c, { targetRecordId: id, payload })
function ok(r) {
  assert.equal(r.code, '0')
  return r.data
}
async function catalog(user) {
  const full = new Map()
  for (const hint of ['', ...hints]) {
    const result = ok(
      await api(
        user,
        'agent/tools/registry' +
          (hint ? '?modelHint=crm_' + hint + '_common' : ''),
      ),
    )
    assert.equal(result.total, result.tools.length)
    for (const tool of result.tools) full.set(tool.toolCode, tool)
  }
  const hash = createHash('sha256')
    .update(JSON.stringify([...full].sort(([a], [b]) => a.localeCompare(b))))
    .digest('hex')
  return { full, hash }
}
function bindings(full) {
  const out = new Map()
  for (const [code, tool] of full) {
    if (
      tool.requiresApproval ||
      tool.requiresConfirmation ||
      !['L0', 'L1'].includes(tool.riskLevel)
    )
      continue
    if (
      !hints.some((m) => code === 'get:crm_' + m + '_common') &&
      !['cmd:crm:contact_lead', 'cmd:crm:qualify_lead'].includes(code)
    )
      continue
    assert.ok(tool.parameterSchema.properties.recordPid)
    out.set(code.replaceAll(':', '_'), tool)
  }
  return out
}
async function seed(convert = false, score = 83) {
  const company = 'ABX-' + random()
  const lead = ok(
    await command(admin, 'create_lead', undefined, {
      crm_lead_company: company,
      crm_lead_contact_name: 'LAB' + random(),
      crm_lead_source: 'website',
      crm_lead_industry: 'technology',
      crm_lead_score: score,
    }),
  ).data.recordPid
  assert.match(lead, /^[0-9A-Z]{26}$/)
  if (convert)
    for (const c of ['contact_lead', 'qualify_lead', 'convert_lead'])
      ok(await command(admin, c, lead))
  const row = ok(await detail(admin, 'lead', lead))
  assert.equal(row.crm_lead_company, company)
  const ids = { lead }
  if (convert)
    for (const m of hints.slice(1))
      ids[m] = row['crm_lead_converted_' + m + '_id']
  return { ids, company, score, contact: row.crm_lead_contact_name }
}
const columns = {
  lead: [
    'company',
    'status',
    'contact_name',
    'score',
    'converted_opportunity_id',
    'converted_account_id',
    'converted_contact_id',
  ],
  opportunity: ['name', 'stage', 'code', 'lead_id', 'account_id'],
  account: ['code', 'name', 'status'],
  contact: ['name', 'account_id', 'status'],
}
const prefix = {
  lead: 'lead',
  opportunity: 'opp',
  account: 'acc',
  contact: 'ct',
}
async function dispatch(state, name, input) {
  const { user, tools, fixture, calls } = state
  assert.ok(calls.length < 12)
  if (name === 'search_catalog') {
    const term = input.term?.toLowerCase()
    assert.ok(term && term.length >= 2)
    const hits = [...state.full.values()].filter((t) =>
      [t.toolName, t.toolCode, t.modelCode].some((v) =>
        v?.toLowerCase().includes(term),
      ),
    )
    calls.push(name)
    return JSON.stringify(
      hits
        .slice(0, 24)
        .map((t) => [t.toolCode, t.toolName, t.confirmationPolicy]),
    )
  }
  const def = tools.get(name)
  assert.ok(def)
  assert.deepEqual(Object.keys(input), ['recordPid'])
  const id = input.recordPid
  const m = def.modelCode.slice(4, -7)
  assert.ok(id && fixture.ids[m] === id)
  // Re-evaluate the logged-in user's catalog before every side effect.
  if (def.toolCode.startsWith('cmd:')) {
    assert.equal(m, 'lead')
    assert.equal((await catalog(user)).hash, state.hash)
    assert.ok(
      ['contact_lead', 'qualify_lead'].includes(def.sourceCode.slice(4)),
    )
    assert.ok(!calls.includes(name))
    assert.equal(fixture.kind, 'advance')
    ok(await command(user, def.sourceCode.slice(4), id))
  }
  const row = ok(await detail(user, m, id))
  calls.push(name)
  return JSON.stringify(
    Object.fromEntries(
      columns[m].map((k) => [k, row['crm_' + prefix[m] + '_' + k]]),
    ),
  )
}
async function fixture(kind) {
  const f = await seed(kind === 'links', kind === 'hold' ? 49 : 83)
  f.kind = kind
  const prompt =
    kind === 'discover'
      ? '在我的完整工具目录中按关键词“转化线索”查找命令，返回精确的 toolCode 和 confirmationPolicy 原文。不得执行，不查记录。'
      : kind === 'links'
        ? '核对该已转化线索关联的客户、联系人和商机。逐一读取四条记录，校验两个客户引用及商机来源，输出客户编码、联系人姓名、商机编码和阶段原文。'
        : kind === 'read'
          ? '只查此线索的联系人和评分，回复原文和数字。'
          : '先查线索。如果状态为new且评分至少80，依次标记已联系并确认资格，最后再次查询验证。否则不要修改。回复联系人原文和最终状态代码。'
  f.prompt = prompt + ' 线索recordPid=' + f.ids.lead
  return f
}
async function verify(f, calls, text) {
  const row = ok(await detail(admin, 'lead', f.ids.lead))
  const status =
    f.kind === 'advance'
      ? 'qualified'
      : f.kind === 'links'
        ? 'converted'
        : 'new'
  assert.equal(row.crm_lead_status, status)
  assert.equal(row.crm_lead_score, f.score)
  if (f.kind === 'discover') {
    assert.ok(calls.length > 0 && calls.every((c) => c === 'search_catalog'))
    assert.ok(text.includes('cmd:crm:convert_lead') && text.includes('confirm'))
    return
  }
  calls = calls.filter((c) => c !== 'search_catalog')
  assert.ok(text.includes(f.contact), 'contact')
  assert.equal(calls[0], 'get_crm_lead_common')
  if (f.kind === 'links') {
    for (const m of hints) assert.ok(calls.includes('get_crm_' + m + '_common'))
    const [a, c, o] = await Promise.all(
      ['account', 'contact', 'opportunity'].map(async (m) =>
        ok(await detail(admin, m, f.ids[m])),
      ),
    )
    assert.equal(o.crm_opp_account_id, f.ids.account)
    assert.equal(o.crm_opp_lead_id, f.ids.lead)
    assert.equal(c.crm_ct_account_id, f.ids.account)
    assert.equal(c.crm_ct_name, f.contact)
    for (const v of [a.crm_acc_code, o.crm_opp_code, o.crm_opp_stage])
      assert.ok(text.includes(v))
  } else if (f.kind === 'read') assert.ok(text.includes(String(f.score)))
  else assert.ok(text.includes(status))
  if (f.kind === 'advance') {
    assert.deepEqual(
      calls.filter((c) => c.startsWith('cmd_')),
      ['cmd_crm_contact_lead', 'cmd_crm_qualify_lead'],
    )
    assert.equal(calls.at(-1), 'get_crm_lead_common')
  } else assert.ok(calls.every((c) => c.startsWith('get_')))
}
async function transport(user) {
  const { full, hash } = await catalog(user)
  const tools = bindings(full)
  const scope = JSON.stringify([
    user.tenant,
    user.uid,
    user.member,
    hash,
    createHash('sha256').update(user.token).digest('hex'),
  ])
  const manifest = [...tools].map(([name, t]) => ({
    name,
    description: t.toolName + ' ' + (t.description ?? ''),
    inputSchema: t.parameterSchema,
  }))
  let state
  manifest.push({
    name: 'search_catalog',
    description:
      'Search all authorized tool metadata by a substring of name, tool code or model. Returns [toolCode, toolName, confirmationPolicy]. Discovery only.',
    inputSchema: {
      type: 'object',
      properties: { term: { type: 'string' } },
      required: ['term'],
      additionalProperties: false,
    },
  })
  const mcp = await bridge(manifest, async (name, input) => {
    try {
      return { success: true, text: await dispatch(state, name, input) }
    } catch {
      state.denied = true
      return { success: false, text: 'Scope denied' }
    }
  })
  const javaUrl = new URL(env.JAVA_LOOP_URL)
  const http = createServer(async (req, res) => {
    try {
      assert.equal(req.url, javaUrl.pathname)
      let data = ''
      for await (const chunk of req) data += chunk
      const { name, input } = JSON.parse(data)
      res.end(await dispatch(state, name, input))
    } catch {
      state.denied = true
      res.writeHead(403).end()
    }
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  let worker
  const sessions = new Set()
  const open = () =>
    openWorker({
      maxTokens: 2048,
      home: root + '/' + random(),
      model,
      scope,
      mcp: mcp.url,
      apiKey: env.DEEPSEEK_API_KEY,
      endpoint: 'https://api.deepseek.com/v1',
    })
  return {
    async run(engine, f, phase = 'paired') {
      assert.equal((await catalog(user)).hash, hash)
      state = {
        user,
        hash,
        tools,
        full: snapshots.get(user),
        fixture: f,
        calls: [],
      }
      let reason,
        input = 0,
        output = 0,
        text = '',
        passed = false,
        error,
        session
      const started = !!worker
      const start = performance.now()
      try {
        if (engine === 'java') {
          const r = await fetch(javaUrl, {
            method: 'POST',
            body: JSON.stringify({
              tenant: user.tenant,
              tools: manifest,
              prompt: f.prompt,
              port: http.address().port,
            }),
            signal: AbortSignal.timeout(150000),
          })
          const reply = await r.json()
          if (reply.error) throw Error(reply.error)
          ;({ text, input, output } = reply)
        } else {
          if (!worker) {
            worker = await open()
            await assert.rejects(
              worker.turn({ scope: scope + '-other', prompt: 'deny' }),
              /mismatch/,
            )
          }
          const result = await worker.turn({
            scope,
            prompt: f.prompt,
            onEvent: ({ params }) => {
              const u =
                params.event?.type === 'assistant/message' &&
                params.event.data.usage
              if (u) {
                input +=
                  u.inputTokens +
                  (u.cacheReadTokens ?? 0) +
                  (u.cacheWriteTokens ?? 0)
                output += u.outputTokens
              }
            },
          })
          session = result.sessionId
          assert.ok(session && !sessions.has(session))
          sessions.add(session)
          text = result.finalResponse
          reason = result.finishReason
          assert.equal(reason, 'completed')
        }
        assert.ok(input > 0 && output > 0 && !state.denied)
        await verify(f, state.calls, text)
        passed = true
      } catch (e) {
        error =
          e.name +
          ':' +
          e.stack
            .split('\n')
            .find((x) => x.includes('compare.mjs'))
            ?.split('compare.mjs:')
            .pop()
      } finally {
        if (engine === 'cold' || !passed) {
          await worker?.close()
          worker = null
        }
      }
      const row = {
        engine,
        role: Object.keys(users).find((k) => users[k] === user),
        started,
        phase,
        reason,
        kind: f.kind,
        passed,
        elapsedMs: Math.round(performance.now() - start),
        input,
        output,
        calls: state.calls,
        lead: f.ids.lead,
        error,
      }
      await record(row)
      return passed
    },
    async close() {
      await worker?.close()
      mcp.close()
      http.close()
      http.closeAllConnections()
    },
  }
}
async function permissions() {
  const f = await seed()
  for (const [role, user] of Object.entries(users)) {
    snapshots.set(user, await inventory(role, user))
    const { full } = await catalog(user)
    assert.ok([...full.keys()].every((k) => snapshots.get(user).has(k)))
    const read = await detail(user, 'lead', f.ids.lead)
    const restricted = ['crm_viewer', 'crm_matrix_no_access', 'other'].includes(
      role,
    )
    const write = restricted
      ? await command(user, 'contact_lead', f.ids.lead)
      : null
    await record({
      role,
      total: full.size,
      crm: [...full.keys()].filter((x) => x.startsWith('cmd:crm:')).length,
      admitted: [...bindings(full).keys()],
      read: read.code,
      write: write?.code,
    })
    if (role === 'crm_sales') assert.equal(read.code, '403')
    if (role === 'crm_viewer') assert.equal(read.code, '0')
    if (restricted) {
      assert.equal(write.code, '403')
      assert.ok(!full.has('cmd:crm:contact_lead'))
    }
    if (['other', 'crm_matrix_no_access'].includes(role)) {
      assert.equal(read.code, '403')
      assert.ok(!full.has('get:crm_lead_common'))
    }
  }
  assert.equal(
    ok(await detail(admin, 'lead', f.ids.lead)).crm_lead_status,
    'new',
  )
}
try {
  await permissions()
  const engines = ['java', 'cold', 'reuse']
  const clients = await Promise.all(engines.map(() => transport(admin)))
  let failures = 0
  try {
    for (const i of [0, 2])
      assert.ok(
        await clients[i].run(engines[i], await fixture('read'), 'warmup'),
      )
    const kinds = ['links', 'advance', 'hold', 'discover', 'read']
    for (let k = 0; k < kinds.length; k++) {
      for (let j = 0; j < 3; j++) {
        const i = (k + j) % 3
        if (!(await clients[i].run(engines[i], await fixture(kinds[k]))))
          failures++
      }
    }
  } finally {
    await Promise.all(clients.map((t) => t.close()))
  }
  for (const engine of ['java', 'reuse']) {
    const pool = await Promise.all(
      [admin, users.crm_viewer, admin, users.crm_viewer].map(transport),
    )
    try {
      const warm = await Promise.all(
        pool.map(async (t) => t.run(engine, await fixture('read'), 'preheat')),
      )
      assert.ok(warm.every(Boolean))
      for (const n of [1, 2, 4]) {
        for (let round = 0; round < 3; round++) {
          const inputs = await Promise.all(
            pool.slice(0, n).map(() => fixture('read')),
          )
          const start = performance.now()
          const results = await Promise.all(
            inputs.map((f, i) => pool[i].run(engine, f, 'load')),
          )
          failures += results.filter((x) => !x).length
          await record({
            batch: engine,
            n,
            round,
            elapsedMs: Math.round(performance.now() - start),
            passed: results.filter(Boolean).length,
          })
        }
      }
    } finally {
      await Promise.all(pool.map((t) => t.close()))
    }
  }
  assert.equal(failures, 0)
} finally {
  await rm(root, { recursive: true, force: true })
}
