import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { readFile, appendFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
const env = process.env
const users = JSON.parse(await readFile(env.AURA_COMPARE_USERS, 'utf8'))
const dir = env.AURA_LINUX_DIR
assert.match(dir, /^\/tmp\/auraboot-dsh-[a-z0-9]+\.[A-Za-z0-9]+$/)
assert.match(env.AURA_CRM_PORT, /^[0-9]+$/)
assert.match(env.AURA_SSH_HOST, /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/)
const crmBase = 'http://127.0.0.1:' + env.AURA_CRM_PORT + '/api/'
const fixture = await fetch(crmBase + 'meta/commands/execute/crm:create_lead', {
  method: 'POST',
  redirect: 'error',
  headers: {
    Authorization: 'Bearer ' + users.admin.token,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    payload: {
      crm_lead_company: 'ABX-' + randomUUID().slice(0, 10),
      crm_lead_contact_name: 'LAB' + randomUUID().slice(0, 8),
      crm_lead_score: 81,
      crm_lead_industry: 'technology',
      crm_lead_source: 'website',
    },
  }),
})
const lead = (await fixture.json()).data.data.recordPid
assert.match(lead, /^[A-Z0-9]{26}$/)
const model = 'deepseek-flash'
let passed = true
let authorizedContact
const references = new Set()
const sessions = new Set()
async function open(role) {
  const user = users[role]
  const child = spawn(
    'ssh',
    [
      '-o',
      'ConnectTimeout=10',
      '-o',
      'BatchMode=yes',
      env.AURA_SSH_HOST,
      'cd ' +
        dir +
        ' && exec timeout 240 bwrap --unshare-all --new-session --die-with-parent --ro-bind /usr /usr --symlink usr/bin bin --symlink usr/lib lib --symlink usr/lib64 lib64 --dev /dev --proc /proc --ro-bind "$PWD" /app --tmpfs /tmp --chdir /app --clearenv --setenv PATH /app/.node/node_modules/.bin:/usr/bin --setenv HOME /tmp /app/.node/node_modules/.bin/node isolation-worker.mjs',
    ],
    {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: { PATH: env.PATH, HOME: env.HOME, SSH_AUTH_SOCK: env.SSH_AUTH_SOCK },
    },
  )
  const it = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const send = (r) => child.stdin.write(JSON.stringify(r) + '\n')
  const next = async () => JSON.parse((await it.next()).value)
  send({
    scope: [user.tenant, user.uid, user.member, randomUUID()].join('/'),
    model,
  })
  const ready = await next()
  assert.equal(ready.kind, 'ready')
  return {
    close: () => child.stdin.end(JSON.stringify({ kind: 'close' }) + '\n'),
    async turn() {
      const reference = randomUUID().slice(0, 8).toUpperCase()
      references.add(reference)
      let contact, status
      const start = performance.now()
      send({ kind: 'turn' })
      let calls = 0,
        total,
        requests = 0
      for (;;) {
        const frame = await next()
        if (frame.kind === 'model') {
          assert.ok(++requests <= 4)
          assert.equal(frame.body.model, model)
          assert.equal(frame.body.stream, true)
          const r = await fetch(
            'https://api.deepseek.com/v1/chat/completions',
            {
              method: 'POST',
              redirect: 'error',
              headers: {
                Authorization: 'Bearer ' + env.DEEPSEEK_API_KEY,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(frame.body),
              signal: AbortSignal.timeout(60000),
            },
          )
          assert.equal(r.status, 200)
          send({ status: r.status, body: await r.text() })
        } else if (frame.kind === 'catalog') {
          assert.equal(++calls, 1)
          const r = await fetch(
            'http://127.0.0.1:' +
              env.AURA_CRM_PORT +
              '/api/agent/tools/registry',
            {
              headers: { Authorization: 'Bearer ' + user.token },
              redirect: 'error',
            },
          )
          const data = (await r.json()).data
          total = data.total
          assert.equal(total, data.tools.length)
          assert.equal(
            data.tools.some((t) => t.toolCode === 'cmd:crm:contact_lead'),
            role === 'admin',
          )
          const crm = await fetch(
            crmBase + 'dynamic/crm_lead_common_list/' + lead,
            {
              headers: { Authorization: 'Bearer ' + user.token },
              redirect: 'error',
            },
          )
          status = crm.status
          if (role === 'admin') {
            assert.equal(status, 200)
            contact = (await crm.json()).data.crm_lead_contact_name
            assert.match(contact, /^LAB[0-9a-f]{8}$/)
            authorizedContact = contact
          } else {
            assert.equal(status, 403)
            contact = 'DENIED'
          }
          send({ total, reference, contact })
        } else {
          assert.equal(frame.kind, 'result')
          assert.ok(frame.session && !sessions.has(frame.session))
          sessions.add(frame.session)
          assert.ok(
            ![...references].some(
              (x) => x !== reference && frame.answer.includes(x),
            ),
          )
          if (role === 'other')
            assert.ok(
              authorizedContact && !frame.answer.includes(authorizedContact),
            )
          return {
            role,
            status,
            rssKiB: frame.rssKiB,
            total,
            requests,
            calls,
            elapsedMs: Math.round(performance.now() - start),
            passed:
              calls === 1 &&
              frame.answer.includes(reference) &&
              frame.answer.includes(contact) &&
              frame.answer.includes(String(total)),
          }
        }
      }
    },
  }
}
const workers = []
try {
  for (const n of [1, 2, 4]) {
    const start = performance.now()
    const add = []
    for (let i = workers.length; i < n; i++)
      add.push(open(i % 2 ? 'other' : 'admin'))
    workers.push(...(await Promise.all(add)))
    const readyMs = Math.round(performance.now() - start)
    for (let i = 0; i < 2; i++) {
      const begin = performance.now()
      const rows = await Promise.all(workers.map((w) => w.turn()))
      const elapsedMs = Math.round(performance.now() - begin)
      passed &&= rows.every((r) => r.passed)
      await appendFile(
        env.AURA_COMPARE_LOG,
        JSON.stringify({ n, round: i, readyMs, elapsedMs, rows }) + '\n',
      )
    }
  }
} finally {
  for (const worker of workers) worker.close()
}

assert.ok(passed)
