import { mapText } from './iterate'

/** structural shape of openai chat-completions streaming chunks; matches openai-node without depending on it */
interface OpenAIChunkLike {
  choices?: readonly ({ delta?: { content?: string | null | undefined } | undefined } | undefined)[]
}

/**
 * adapter for openai chat-completions streams. accepts `await openai.chat.completions.create({ stream: true })`
 * directly and yields the textual deltas, skipping tool-call and finish-only chunks
 */
export function fromOpenAI (source: AsyncIterable<OpenAIChunkLike>) {
  return mapText(source, (chunk) => {
    const text = chunk.choices?.[0]?.delta?.content

    return typeof text === 'string' ? text : undefined
  })
}
