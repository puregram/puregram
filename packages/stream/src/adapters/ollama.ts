import { mapText } from './iterate'

/** structural shape of an ollama chat streaming chunk */
interface OllamaChunkLike {
  message?: { content?: string | undefined } | undefined
}

/** adapter for `ollama.chat({ ..., stream: true })` — yields the assistant message content deltas */
export function fromOllama (source: AsyncIterable<OllamaChunkLike>) {
  return mapText(source, chunk => chunk.message?.content)
}
