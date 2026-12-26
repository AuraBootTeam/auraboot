// Validate real identities before building the union of global and per-model tools.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFile } from 'node:fs/promises'

const env = process.env
assert.match(env.AURA_CRM_PORT, /^[0-9]+$/)
export async function inventory(role, user) {
  async function get(path) {
    const r = await fetch(
      'http://127.0.0.1:' + env.AURA_CRM_PORT + '/api/' + path,
      {
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + user.token },
        signal: AbortSignal.timeout(15000),
      },
    )
    if (r.status === 403 && path.startsWith('meta/models')) return null
    assert.ok(r.ok)
    // IAM identifiers exceed the JS safe integer range.
    const data = JSON.parse(
      (await r.text()).replace(
        /("(?:tenantId|id|memberId)"\s*:\s*)(\d{16,})/g,
        '$1"$2"',
      ),
    )
    assert.equal(data.code, '0')
    return data.data
  }
  const me = (await get('auth/me')).user
  assert.equal(String(me.tenantId), user.tenant)
  assert.equal(String(me.id), user.uid)
  const claims = Buffer.from(user.token.split('.')[1], 'base64url').toString()
  assert.equal(claims.match(/"memberId"\s*:\s*"?(\d+)/)?.[1], user.member)
  const tools = new Map()
  async function add(hint) {
    const data = await get(
      'agent/tools/registry' +
        (hint ? '?modelHint=' + encodeURIComponent(hint) : ''),
    )
    assert.equal(data.total, data.tools.length)
    for (const t of data.tools) tools.set(t.toolCode, t)
  }
  await add()
  const global = tools.size
  const models = []
  for (let page = 1; ; page++) {
    const data = await get('meta/models?page=' + page + '&size=500')
    if (data === null) {
      assert.equal(role, 'other')
      break
    }
    assert.equal(data.current, page)
    models.push(...data.records.map((m) => m.code))
    if (models.length === data.total) break
    assert.ok(data.records.length > 0 && models.length < data.total)
  }
  assert.equal(new Set(models).size, models.length)
  for (const model of models) await add(model)
  const names = [...tools.keys()].sort()
  const crm = names.filter((t) => t.includes(':crm:') || t.includes(':crm_'))
  const admitted = names.filter((x) => x.startsWith('get:crm_'))
  const canChange = tools.has('cmd:crm:contact_lead')
  const canRead = tools.has('get:crm_lead_common')
  assert.equal(canChange, ['crm_sales', 'admin'].includes(role))
  assert.equal(canRead, ['crm_sales', 'admin', 'crm_viewer'].includes(role))
  await appendFile(
    env.AURA_COMPARE_LOG,
    JSON.stringify({
      inventory: role,
      global,
      models: models.length,
      crmModels: models.filter((m) => m.startsWith('crm_')).length,
      total: tools.size,
      crm: crm.length,
      crmGets: admitted.length,
      canRead,
      canChange,
      digest: createHash('sha256').update(JSON.stringify(names)).digest('hex'),
    }) + '\n',
  )
  return tools
}
