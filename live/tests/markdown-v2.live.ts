import { afterAll, describe, expect, it } from 'vitest'

import { Formatted, toMarkdown, type Entity } from '../../packages/markup/src'
import { botApi, canonicalEntities } from '../bot-api'
import { readLiveEnv } from '../env'

const env = readLiveEnv()

function make (type: string, offset: number, length: number) {
  return { type, offset, length } as Entity
}

const cases: [string, string, Entity[]][] = [
  ['italic over underline', 'a', [make('italic', 0, 1), make('underline', 0, 1)]],
  ['underline over italic', 'a', [make('underline', 0, 1), make('italic', 0, 1)]],
  ['italic inside underline', 'abc', [make('underline', 0, 3), make('italic', 1, 1)]],
  ['underline inside italic', 'abc', [make('italic', 0, 3), make('underline', 1, 1)]],
  ['adjacent italic then underline', 'ab', [make('italic', 0, 1), make('underline', 1, 1)]],
  ['adjacent underline then italic', 'ab', [make('underline', 0, 1), make('italic', 1, 1)]],
  ['literal underscores', 'a_b__c', [make('italic', 0, 6), make('underline', 0, 6)]],
  ['astral and accented text', '😀é😀x', [make('underline', 0, 6), make('italic', 5, 1)]],
  ['line break inside both', 'a\nb', [make('italic', 0, 3), make('underline', 0, 3)]],
  ['bold around both', 'a', [make('bold', 0, 1), make('italic', 0, 1), make('underline', 0, 1)]]
]

describe.skipIf(env === null)('markdownv2 italic and underline delimiters', () => {
  const api = botApi(env ?? { token: '', chatId: 0 })

  afterAll(async () => {
    await api.cleanup()
  })

  for (const [name, text, entities] of cases) {
    it(`serializer output for "${name}" delivers the intended entities`, async () => {
      const source = toMarkdown(new Formatted(text, entities))
      const message = await api.send({ text: source, parse_mode: 'MarkdownV2' })

      expect(message.text, JSON.stringify(source)).toBe(text)
      expect(canonicalEntities(message.entities), JSON.stringify(source)).toEqual(canonicalEntities(entities))
    })
  }

  it('the carriage return separator is stripped from the delivered text', async () => {
    const message = await api.send({ text: '_\r__a___', parse_mode: 'MarkdownV2' })

    expect(message.text).toBe('a')
    expect(canonicalEntities(message.entities)).toEqual(canonicalEntities([make('italic', 0, 1), make('underline', 0, 1)]))
  })

  it('the documented empty bold separator yields the same entities', async () => {
    const message = await api.send({ text: '___italic underline_**__', parse_mode: 'MarkdownV2' })

    expect(message.text).toBe('italic underline')
    expect(canonicalEntities(message.entities)).toEqual(canonicalEntities([make('italic', 0, 16), make('underline', 0, 16)]))
  })

  it('without a separator the pair is parsed greedily, which is why one is needed', async () => {
    const message = await api.send({ text: '___a___', parse_mode: 'MarkdownV2' }).catch((error: unknown) => error)

    console.info('[live] ___a___ ->', message instanceof Error ? message.message : JSON.stringify(message))
  })
})
