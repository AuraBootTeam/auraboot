import { createInterface } from 'node:readline'
import { bridge } from './bridge.mjs'
import { run } from './runtime.mjs'

const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]()
const send = message => process.stdout.write(JSON.stringify(message) + '\n')
async function read() {
  const { value, done } = await lines.next()
  if (done) throw new Error('Host disconnected')
  return JSON.parse(value)
}

const { home, sessionId, model, endpoint, apiKey, prompt, tools } = await read()
let tail = Promise.resolve()
let sequence = 0
let inputTokens = 0
let outputTokens = 0
const server = await bridge(tools, (name, input) => {
  // No authority, approval, run identity or routing metadata comes from MCP.
  tail = tail.then(async () => {
    const id = ++sequence
    send({ type: 'call', id, name, input })
    const result = await read()
    if (result.id !== id) throw new Error('Mismatched tool reply')
    return result
  })
  return tail
})
try {
  const result = await run({ home, sessionId, model, endpoint, apiKey, prompt, mcp: server.url,
    onEvent({ method, params }) {
      if (params.event?.type === 'assistant/message') {
        // pi-ai separates cache hits from input. Match the Java prompt_tokens total.
        const usage = params.event.data.usage
        if (usage) {
          inputTokens += (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
          outputTokens += usage.outputTokens ?? 0
        }
      }
      send({ type: 'event', method, inputTokens, outputTokens, sessionId: params.sessionId, event: params.event?.type, status: params.status })
    },
  })
  send({ type: 'done', inputTokens, outputTokens, sessionId: result.sessionId, reason: result.finishReason, text: result.finalResponse })
} finally {
  server.close()
  process.stdin.destroy()
}
