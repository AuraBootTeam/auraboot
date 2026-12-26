import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { bridge } from './bridge.mjs'

test('separate capabilities, explicit tool allowlist, no browser origins', async t => {
  const tools = [{ name: 'lookup', inputSchema: { type: 'object', properties: {} } }]
  const open = async value => {
    const server = await bridge(tools, async () => ({ success: true, text: value }))
    const client = new Client({ name: 'test', version: '1' })
    t.after(async () => { await client.close(); server.close() })
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url)))
    return { client, url: server.url }
  }
  const [a, b] = await Promise.all([open('a'), open('b')])
  assert.deepEqual((await a.client.listTools()).tools.map(tool => tool.name), ['lookup'])
  assert.equal((await a.client.callTool({ name: 'lookup' })).content[0].text, 'a')
  assert.equal((await b.client.callTool({ name: 'lookup' })).content[0].text, 'b')
  await assert.rejects(a.client.callTool({ name: 'unlisted' }))
  assert.equal((await fetch(new URL(new URL(b.url).pathname, a.url))).status, 403)
  assert.equal((await fetch(a.url, { headers: { Origin: 'http://localhost' } })).status, 403)
})
