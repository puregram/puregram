/** adapter for a web `ReadableStream<string>` — drains it via a reader and yields the chunks */
export function fromTextStream (stream: ReadableStream<string>) {
  return {
    [Symbol.asyncIterator] () {
      const reader = stream.getReader()
      const finished = { value: undefined, done: true } as const

      return {
        async next () {
          while (true) {
            const { value, done } = await reader.read()

            if (done) {
              reader.releaseLock()

              return finished
            }

            if (typeof value === 'string' && value.length > 0) {
              return { value, done: false }
            }
          }
        },
        async return () {
          await reader.cancel().catch(() => {})
          reader.releaseLock()

          return finished
        }
      }
    }
  }
}
