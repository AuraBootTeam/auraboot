import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { bridge } from './bridge.mjs'

test('separate capabilities, explicit tool allowlist, no browser origins', async (t) => {
  const tools = [
    { name: 'lookup', inputSchema: { type: 'object', properties: {} } },
  ]
  const open = async (value) => {
    const server = await bridge(tools, async () => ({
      success: true,
      text: value,
    }))
    const client = new Client({ name: 'test', version: '1' })
    t.after(async () => {
      await client.close()
      server.close()
    })
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url)))
    return { client, url: server.url }
  }
  const [a, b] = await Promise.all([open('a'), open('b')])
  assert.deepEqual(
    (await a.client.listTools()).tools.map((tool) => tool.name),
    ['lookup'],
  )
  assert.equal(
    (await a.client.callTool({ name: 'lookup' })).content[0].text,
    'a',
  )
  assert.equal(
    (await b.client.callTool({ name: 'lookup' })).content[0].text,
    'b',
  )
  await assert.rejects(a.client.callTool({ name: 'unlisted' }))
  assert.equal(
    (await fetch(new URL(new URL(b.url).pathname, a.url))).status,
    403,
  )
  assert.equal(
    (await fetch(a.url, { headers: { Origin: 'http://localhost' } })).status,
    403,
  )
})

import { leadCsvRow, receiptFields } from './probe-data.mjs'

test('device exports only canonical synthetic CRM cells', () => {
  const row = {
    crm_lead_contact_name: 'ORDER000045',
    crm_lead_score: '85',
    crm_lead_status: 'new',
  }
  assert.equal(leadCsvRow(row), 'ORDER000045,85,new')
  for (const change of [
    { crm_lead_score: [85] },
    { crm_lead_status: 'new,extra' },
    { crm_lead_contact_name: 'ORDER000045\nextra' },
  ]) {
    assert.throws(() => leadCsvRow({ ...row, ...change }))
  }
})

test('comparison logs keep only known tools and typed counters', () => {
  const row = {
    role: 'admin',
    total: 12,
    crm: 3,
    admitted: ['get_crm_lead_common'],
    read: '0',
  }
  assert.deepEqual(receiptFields({ ...row, extra: 'secret' }), {
    ...row,
    write: undefined,
  })
  assert.throws(() => receiptFields({ ...row, admitted: ['unknown'] }))
  assert.throws(() => receiptFields({ ...row, total: -2 }))
  const sample = {
    lead: 'X'.repeat(26),
    calls: ['search_catalog'],
    input: 30,
    output: 2,
    elapsedMs: 200,
    reason: 'unexpected',
    text: 'hidden',
  }
  assert.equal(receiptFields(sample).reason, 'incomplete')
  assert.equal(receiptFields(sample).text, undefined)
  assert.throws(() => receiptFields({ ...sample, input: '30' }))
})
