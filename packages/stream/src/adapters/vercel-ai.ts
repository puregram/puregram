import { mapText } from './iterate'

/** structural shape of a vercel ai sdk `streamText` result */
interface VercelAILike {
  textStream: AsyncIterable<string>
}

/** adapter for the vercel ai sdk's `streamText({...})` return value — surfaces its `textStream` */
export function fromVercelAI (result: VercelAILike) {
  return mapText(result.textStream, chunk => chunk)
}
