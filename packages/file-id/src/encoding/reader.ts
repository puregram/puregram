import { FileIdParseError } from '../errors'

export class BinaryReader {
  private readonly buffer: Uint8Array
  private readonly view: DataView
  private readonly input: string | undefined
  private offset = 0

  constructor (buffer: Uint8Array, input?: string) {
    this.input = input
    this.buffer = buffer
    this.view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  }

  get position () {
    return this.offset
  }

  get remaining () {
    return this.buffer.byteLength - this.offset
  }

  readI32 () {
    this.ensure(4)

    const value = this.view.getInt32(this.offset, true)

    this.offset += 4

    return value
  }

  readU32 () {
    this.ensure(4)

    const value = this.view.getUint32(this.offset, true)

    this.offset += 4

    return value
  }

  readI64 () {
    this.ensure(8)

    const value = this.view.getBigInt64(this.offset, true)

    this.offset += 8

    return value
  }

  readU8 () {
    this.ensure(1)

    const value = this.view.getUint8(this.offset)

    this.offset += 1

    return value
  }

  readBytes (count: number) {
    this.ensure(count)

    const slice = this.buffer.slice(this.offset, this.offset + count)

    this.offset += count

    return slice
  }

  skip (count: number) {
    this.ensure(count)

    this.offset += count
  }

  private ensure (count: number) {
    if (!Number.isSafeInteger(count) || count < 0 || count > this.remaining) {
      throw new FileIdParseError('unexpected end of data', this.input)
    }
  }
}

export class BinaryWriter {
  private readonly chunks: Uint8Array[] = []

  writeI32 (value: number) {
    const buffer = new ArrayBuffer(4)

    new DataView(buffer).setInt32(0, value, true)
    this.chunks.push(new Uint8Array(buffer))
  }

  writeU32 (value: number) {
    const buffer = new ArrayBuffer(4)

    new DataView(buffer).setUint32(0, value, true)
    this.chunks.push(new Uint8Array(buffer))
  }

  writeI64 (value: bigint) {
    const buffer = new ArrayBuffer(8)

    new DataView(buffer).setBigInt64(0, value, true)
    this.chunks.push(new Uint8Array(buffer))
  }

  writeU8 (value: number) {
    this.chunks.push(new Uint8Array([value]))
  }

  writeBytes (bytes: Uint8Array) {
    this.chunks.push(bytes)
  }

  toBytes () {
    let length = 0

    for (const chunk of this.chunks) {
      length += chunk.byteLength
    }

    const out = new Uint8Array(length)
    let offset = 0

    for (const chunk of this.chunks) {
      out.set(chunk, offset)
      offset += chunk.byteLength
    }

    return out
  }
}
