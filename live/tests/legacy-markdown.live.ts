import { afterAll, describe, expect, it } from 'vitest'

import { Markdown } from '../../packages/puregram/src/parse-mode'
import { botApi, canonicalEntities } from '../bot-api'
import { readLiveEnv } from '../env'

const env = readLiveEnv()

describe.skipIf(env === null)('legacy markdown', () => {
  const api = botApi(env ?? { token: '', chatId: 0 })

  afterAll(async () => {
    await api.cleanup()
  })

  it('keeps a backslash before an ordinary character', async () => {
    const text = 'C:\\dir\\file and a\\b'
    const message = await api.send({ text: Markdown.escape(text), parse_mode: 'Markdown' })

    expect(message.text).toBe(text)
    expect(message.entities ?? []).toEqual([])
  })

  it('escapes a delimiter that follows a backslash', async () => {
    const text = 'a\\_b*c`d[e]f'
    const message = await api.send({ text: Markdown.escape(text), parse_mode: 'Markdown' })

    expect(message.text).toBe(text)
    expect(message.entities ?? []).toEqual([])
  })

  it('bold and italic reopen around their delimiter', async () => {
    const bold = await api.send({ text: Markdown.bold('2*2=4'), parse_mode: 'Markdown' })
    const italic = await api.send({ text: Markdown.italic('snake_case'), parse_mode: 'Markdown' })

    expect(bold.text).toBe('2*2=4')
    expect(canonicalEntities(bold.entities)).toEqual(canonicalEntities([{ type: 'bold', offset: 0, length: 1 }, { type: 'bold', offset: 2, length: 3 }]))
    expect(italic.text).toBe('snake_case')
    expect(canonicalEntities(italic.entities)).toEqual(canonicalEntities([{ type: 'italic', offset: 0, length: 5 }, { type: 'italic', offset: 6, length: 4 }]))
  })

  it('a link label containing a closing bracket splits into adjacent links', async () => {
    const message = await api.send({ text: Markdown.url('a]b', 'https://example.com/'), parse_mode: 'Markdown' })

    expect(message.text).toBe('a]b')
    expect((message.entities ?? []).map(e => e.type)).toEqual(['text_link', 'text_link'])
  })
})
