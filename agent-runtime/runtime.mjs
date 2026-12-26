import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Each invocation owns one SDK process, workspace and private profile.
export async function openWorker({
  home,
  model,
  endpoint,
  mcp,
  apiKey,
  scope,
  maxTokens = 512,
}) {
  if (!scope) throw new Error('Worker scope required')
  if (!endpoint || !model || !apiKey) throw new Error('Missing model route')
  const cwd = join(home, 'workspace')
  await mkdir(cwd, { recursive: true, mode: 0o700 })
  const patch = join(home, 'aura.patch.yml')
  const providers = {
    aura: {
      api: 'openai-completions',
      apiKeyEnv: 'AURA_MODEL_KEY',
      baseURL: endpoint,
      models: [{ id: model, name: model, contextWindow: 8192 }],
      retryPolicy: { mode: 'normal', maxRetries: 0 },
    },
  }
  const insert = [
    {
      id: 'aura-model',
      name: '@deepseek-ai/dsh-llm-pi-ai',
      config: { providers },
    },
  ]
  if (mcp)
    insert.push({
      id: 'aura-tools',
      name: '@deepseek-ai/dsh-mcp-client',
      config: {
        serverName: 'aura',
        transport: 'streamable-http',
        url: mcp,
      },
    })
  await writeFile(
    patch,
    JSON.stringify([
      ...[
        'persistent-bash',
        'persistent-pwsh',
        'tool-fs',
        'terminal-bash',
        'terminal-pwsh',
        'mcp-resources',
      ].map((id) => ({ id, disabled: true })),
      { id: 'sandbox-policy', config: { mode: 'read-only' } },
      { insert },
    ]),
    { mode: 0o600 },
  )
  const harness = new DeepSeekHarness({
    profile: 'sdk-minimal',
    dshHome: home,
    processCwd: cwd,
    patches: [patch],
    provider: 'aura',
    model,
    maxTokens,
    requestTimeoutMs: 120000,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      AURA_MODEL_KEY: apiKey,
      DSH_SYSTEM_PROMPT:
        'Use the supplied business tools. Never guess a result.',
    },
    approvalRequests: true,
  })
  try {
    harness.client.start()
    harness.client.onRequest(async () => ({ outcome: 'rejected' }))
    await harness.start()
  } catch (error) {
    await harness.close()
    throw error
  }
  let busy = false
  let closed = false
  async function close() {
    if (closed) return
    closed = true
    await harness.close()
  }
  return {
    close,
    async turn({ prompt, sessionId, onEvent, scope: caller }) {
      if (caller !== scope)
        throw new Error('Worker identity or catalog mismatch')
      if (busy || closed) throw new Error('Worker unavailable')
      if (!prompt?.trim() || prompt.trimStart().startsWith('/'))
        throw new Error('Ordinary prompts only')
      busy = true
      try {
        const session = sessionId
          ? await harness.resumeSession(sessionId)
          : harness.session()
        const input = model.startsWith('qwen3:')
          ? prompt + ' /no_think'
          : prompt
        return await session.run(input, { onNotification: onEvent })
      } catch (error) {
        await close()
        throw error
      } finally {
        busy = false
      }
    },
  }
}

export async function run(options) {
  const scope = Symbol('single use')
  const worker = await openWorker({ ...options, scope })
  try {
    return await worker.turn({ ...options, scope })
  } finally {
    await worker.close()
  }
}
