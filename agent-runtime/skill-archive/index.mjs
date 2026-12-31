// dsh-upstream-skills still uses the Node stream listing API. Remove this
// adapter when it supports tar's web streams. No filesystem extraction.
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { list } from 'archive-reader'

export function t({ strict, onReadEntry }) {
  return async (source) => {
    await list({
      input: Readable.toWeb(source),
      strict,
      async onEntry(entry) {
        const events = Object.assign(new EventEmitter(), {
          path: entry.path, type: entry.type, size: entry.size,
        })
        // DSH signals rejection synchronously with archive.destroy(error).
        // After web-stream read-ahead, destroy can be a no-op on a closed
        // source. Preserve the rejection even then, only during the callback.
        const destroy = source.destroy
        const own = Object.getOwnPropertyDescriptor(source, 'destroy')
        let failure
        source.destroy = function (error) {
          failure ??= error
          return destroy.call(this, error)
        }
        try {
          onReadEntry(events)
        } finally {
          if (own) Object.defineProperty(source, 'destroy', own)
          else delete source.destroy
        }
        if (failure) throw failure
        if (events.listenerCount('data')) {
          for await (const chunk of entry.body) events.emit('data', Buffer.from(chunk))
        }
        events.emit('end')
      },
    })
  }
}
