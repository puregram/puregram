import { describe, expect, it } from 'vitest'

import { rleEncode } from '../../src/encoding/rle'
import { FileIdParseError } from '../../src/errors'
import { parseFileUniqueId } from '../../src/file-unique-id/parse'

describe('parseFileUniqueId', () => {
  it('parses a document unique_id', () => {
    const u = parseFileUniqueId('AgADegAD997LEQ')

    expect(u.kind).toBe('document')

    if (u.kind !== 'document') {
      throw new Error('expected document')
    }

    expect(u.id).toBe(1282363671355326586n)
  })

  it('parses a document unique_id from luckydonald fixture', () => {
    const u = parseFileUniqueId('AgADBAsAAgKLowAB')

    expect(u.kind).toBe('document')

    if (u.kind !== 'document') {
      throw new Error('expected document')
    }

    expect(u.id).toBe(46033261910035204n)
  })
})

describe('parseFileUniqueId malformed input', () => {
  it('throws FileIdParseError instead of a RangeError', () => {
    for (const input of ['', 'a', 'AAAA', '!!!!']) {
      expect(() => parseFileUniqueId(input)).toThrow(FileIdParseError)
    }
  })
})

describe('parseFileUniqueId web ids with dropped trailing zeros', () => {
  it('parses a web id whose alignment padding was dropped', () => {
    const url = 'http://a.b/c'
    const raw = new Uint8Array([0, 0, 0, 0, url.length, ...new TextEncoder().encode(url)])
    const input = Buffer.from(rleEncode(raw)).toString('base64url')

    expect(parseFileUniqueId(input)).toMatchObject({ kind: 'web', url })
  })
})
