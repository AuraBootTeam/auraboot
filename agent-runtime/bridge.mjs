import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

// The process owner supplies the catalog and resolves all operations. A new
// loopback capability is minted on every launch, including persisted resumes.
export async function bridge(tools, call) {
  const path = '/' + randomBytes(32).toString('hex')
  const listener = createServer(async (req, res) => {
    if (req.url !== path || req.headers.origin || req.headers.host !== '127.0.0.1:' + listener.address().port) {
      res.writeHead(403).end()
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end()
      return
    }
    const server = new Server({ name: 'aura', version: '1' }, { capabilities: { tools: {} } })
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }))
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      if (!tools.some(t => t.name === params.name)) throw new Error('Unknown capability')
      const result = await call(params.name, params.arguments ?? {})
      return { content: [{ type: 'text', text: result.text }], isError: !result.success }
    })
    res.on('close', () => server.close())
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res)
    } catch {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    }
  })
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  return {
    url: 'http://127.0.0.1:' + listener.address().port + path,
    close() { listener.close(); listener.closeAllConnections() },
  }
}
