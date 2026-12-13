const finished = { value: undefined, done: true } as const

type Upstream<T> = AsyncIterable<T> | Iterable<T>

function open<T> (source: Upstream<T>) {
  return Symbol.asyncIterator in source ? source[Symbol.asyncIterator]() : source[Symbol.iterator]()
}

/**
 * maps each upstream item to text, dropping empty results. unlike an async generator over `for await`,
 * `return()` reaches the upstream iterator at once instead of queueing behind a pending `next()`
 */
export function mapText<T> (source: Upstream<T>, pick: (item: T) => string | undefined) {
  return {
    [Symbol.asyncIterator] () {
      const upstream = open(source)

      return {
        async next () {
          while (true) {
            const step = await upstream.next()

            if (step.done === true) {
              return finished
            }

            const text = pick(await Promise.resolve(step.value))

            if (text !== undefined && text.length > 0) {
              return { value: text, done: false }
            }
          }
        },
        async return () {
          await upstream.return?.()

          return finished
        }
      }
    }
  }
}

/** pairs a generator with the upstream iterator it drains so that `return()` closes the upstream immediately */
export function closingUpstream<T> (
  generator: AsyncGenerator<T>,
  upstream: AsyncIterator<unknown> | Iterator<unknown>
) {
  return {
    [Symbol.asyncIterator] () {
      return {
        next: () => generator.next(),
        async return () {
          const closing = Promise.resolve(upstream.return?.())

          generator.return(undefined).catch(() => {})
          await closing

          return finished
        }
      }
    }
  }
}
