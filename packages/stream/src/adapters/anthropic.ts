import { mapText } from './iterate'

/** structural shape of an anthropic raw stream event */
interface AnthropicEventLike {
  type?: string
  delta?: { type?: string, text?: string } | undefined
}

/**
 * adapter for anthropic's raw event stream — pass the iterator returned by `stream.iter()` (or any
 * `AsyncIterable` over events). emits only `content_block_delta` text events
 */
export function fromAnthropic (source: AsyncIterable<AnthropicEventLike>) {
  return mapText(source, event =>
    event.type === 'content_block_delta' && typeof event.delta?.text === 'string' ? event.delta.text : undefined)
}
