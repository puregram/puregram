import { UTF8Decoder } from '@zxing/text-encoding/cjs/coders/utf-8/UTF8Decoder.js'
import { Stream } from '@zxing/text-encoding/cjs/common/Stream.js'
import { finished } from '@zxing/text-encoding/cjs/encoding/finished.js'
import { Buffer as PortableBuffer } from 'buffer/index.js'

export const ByteBuffer: typeof globalThis.Buffer | typeof PortableBuffer = globalThis.Buffer ?? PortableBuffer

export function decodeFormComponent (value: string) {
  const bytes = ByteBuffer.from(value.replace(/\+/g, ' '), 'utf8')
  let length = 0

  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x25 && i + 2 < bytes.length) {
      const hex = String.fromCharCode(bytes[i + 1]!, bytes[i + 2]!)

      if (/^[\da-f]{2}$/i.test(hex)) {
        bytes[length++] = parseInt(hex, 16)
        i += 2
        continue
      }
    }

    bytes[length++] = bytes[i]!
  }

  const decoder = new UTF8Decoder({ fatal: false })
  const stream = new Stream(bytes.subarray(0, length))
  let result = ''

  for (;;) {
    const codePoint = decoder.handler(stream, stream.read())

    if (codePoint === finished) {
      return result
    }

    if (typeof codePoint === 'number') {
      result += String.fromCodePoint(codePoint)
    }
  }
}
