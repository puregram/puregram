import type { TelegramInputRichBlock } from '@puregram/api'
import { describe, expect, it } from 'vitest'

import { rich, RichError } from '../src'
import { parseHtml } from '../src/parsers/html'
import { parseMarkdown } from '../src/parsers/markdown'
import { serializeBlocks } from '../src/serializers'

const HOSTILE = [
  '</tg-math><tg-button type="url" url="https://evil.example">x</tg-button>',
  '"><img src="https://evil.example/x.png"/>',
  '](https://evil.example)[x',
  '$$ x $$',
  '| a | b |\n|---|---|',
  '\u00010\u0001',
  '<!-- x',
  '&#60;script&#62;',
  '```\n# heading\n```',
  '\n\n# heading\n\n> quote\n\n- item'
]

const kinds = (blocks: readonly TelegramInputRichBlock[]) => blocks.map(b => b.type)

describe('hostile text survives a serialize and parse round trip as one paragraph', () => {
  for (const text of HOSTILE) {
    const blocks: TelegramInputRichBlock[] = [
      { type: 'paragraph', text: ['pre ', { type: 'bold', text }, ' post'] }
    ]

    it(`html: ${JSON.stringify(text).slice(0, 30)}`, () => {
      const parsed = parseHtml(serializeBlocks(blocks, 'html'), {})

      expect(parsed).toEqual(blocks)
    })

    it(`markdown: ${JSON.stringify(text).slice(0, 30)}`, () => {
      const parsed = parseMarkdown(serializeBlocks(blocks, 'markdown'), {})

      expect(parsed).toEqual(blocks)
    })
  }
})

describe('hostile attribute values stay inside their attribute', () => {
  const url = '" url="https://evil.example" x="'

  it('html link, emoji id and anchor names', () => {
    const blocks: TelegramInputRichBlock[] = [{
      type: 'paragraph',
      text: [
        { type: 'url', text: 'a', url },
        { type: 'anchor_link', text: 'b', anchor_name: url },
        { type: 'custom_emoji', custom_emoji_id: url, alternative_text: url }
      ]
    }]
    const parsed = parseHtml(serializeBlocks(blocks, 'html'), {})

    expect(parsed).toEqual(blocks)
  })

  it('markdown link with parens and pipes', () => {
    const blocks: TelegramInputRichBlock[] = [{
      type: 'paragraph',
      text: { type: 'url', text: 'a', url: 'https://x.example/a)b(c|d e\\' }
    }]
    const parsed = parseMarkdown(serializeBlocks(blocks, 'markdown'), {})

    expect(parsed).toHaveLength(1)
    expect(JSON.stringify(parsed)).toContain('x.example')
  })
})

describe('math expressions cannot break out of tg-math', () => {
  for (const dialect of ['html', 'markdown'] as const) {
    for (const expression of ['x</tg-math><b>y', 'x</TG-MATH >', '</tg-math-block>']) {
      it(`${dialect}: ${expression}`, () => {
        const inline: TelegramInputRichBlock[] = [{ type: 'paragraph', text: { type: 'mathematical_expression', expression } }]
        const block: TelegramInputRichBlock[] = [{ type: 'mathematical_expression', expression }]

        for (const blocks of [inline, block]) {
          let output: string | undefined

          try {
            output = serializeBlocks(blocks, dialect)
          } catch (error) {
            expect(error).toBeInstanceOf(RichError)
          }

          if (output !== undefined) {
            const parsed = dialect === 'html' ? parseHtml(output, {}) : parseMarkdown(output, {})

            expect(JSON.stringify(parsed)).toContain('mathematical_expression')
            expect(kinds(parsed)).toHaveLength(1)
          }
        }
      })
    }
  }
})

describe('tagged templates never re-parse interpolated strings', () => {
  for (const tag of [rich.md, rich.html]) {
    it('keeps a hostile value as literal text', () => {
      for (const value of HOSTILE) {
        const message = tag`<b>hi</b> ${value} end`

        expect(message.blocks).toHaveLength(1)
        expect(message.blocks?.[0]?.type).toBe('paragraph')
        expect(JSON.stringify(message.blocks)).not.toMatch(/"type":"(button|photo|url)"/)
      }
    })

    it('keeps a hostile value inside a link url', () => {
      const message = tag`<a href="${'https://a.example/'}${'" x="'}">t</a>`

      expect(JSON.stringify(message.blocks)).toContain('t')
    })
  }
})

describe('interpolated media and link urls', () => {
  const urls = ['https://a.example/x) ![y](https://evil.example/z.png', 'https://a.example/x" src="https://evil.example/z.png', 'https://a.example/x\n\n# h']

  it('markdown image and link keep the url in one block', () => {
    for (const url of urls) {
      const image = rich.md`![alt](${url})`
      const link = rich.md`[text](${url})`

      expect(image.blocks).toHaveLength(1)
      expect(link.blocks).toHaveLength(1)
      expect(JSON.stringify(image.blocks)).toContain(JSON.stringify(url).slice(1, -1))
      expect(JSON.stringify(link.blocks)).toContain(JSON.stringify(url).slice(1, -1))
    }
  })

  it('html img and anchor keep the url in one attribute', () => {
    for (const url of urls) {
      const image = rich.html`<img src="${url}"/>`
      const link = rich.html`<a href="${url}">t</a>`

      expect(image.blocks).toHaveLength(1)
      expect(link.blocks).toHaveLength(1)
      expect(JSON.stringify(image.blocks)).toContain(JSON.stringify(url).slice(1, -1))
      expect(JSON.stringify(link.blocks)).toContain(JSON.stringify(url).slice(1, -1))
    }
  })
})
