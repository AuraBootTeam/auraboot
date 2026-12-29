import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { readFile } from 'node:fs/promises'
import { create } from 'archive-reader'
import { zipSync, unzipSync } from 'fflate'

// Resolve from the actual consumer, including when npm nests its dependencies.
const require = createRequire(import.meta.url)
const { t } = await import(createRequire(require.resolve('@deepseek-ai/dsh-upstream-skills')).resolve('tar'))
const archive = () => Readable.fromWeb(create({ gzip: true }, ['package.json', 'bridge.mjs']))

test('DSH listing skips unused files and streams the selected file', async () => {
  const received = []
  let finished = false
  await pipeline(archive(), t({
    strict: true,
    onReadEntry(entry) {
      if (entry.path !== 'bridge.mjs') return
      assert.equal(entry.type, 'File')
      entry.on('data', chunk => received.push(chunk))
      entry.on('end', () => { finished = true })
    },
  }))
  assert.ok(finished)
  assert.deepEqual(Buffer.concat(received), await readFile('bridge.mjs'))
})

test('DSH selection failure aborts the archive pipeline', async () => {
  const source = archive()
  await assert.rejects(pipeline(source, t({
    strict: true,
    onReadEntry(entry) {
      if (entry.size > 1) source.destroy(new Error('size limit'))
    },
  })), /size limit/)
})

test('office helper can round-trip archive data', () => {
  const bytes = new Uint8Array([1, 2, 3])
  assert.deepEqual(unzipSync(zipSync({ sample: bytes })).sample, bytes)
})
