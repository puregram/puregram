import { describe, expect, it } from 'vitest'

import { rich } from '../src/namespace'

const blocksOf = (message: { toInputRichMessage: () => unknown }) =>
  (message.toInputRichMessage() as { blocks: unknown[] }).blocks

describe('interpolated markdown media urls', () => {
  const urls = {
    'https://example.com/clip.mp4': 'video',
    'https://example.com/song.mp3': 'audio',
    'https://example.com/report.pdf': 'document',
    'https://example.com/pic.png': 'photo'
  } as const

  for (const [url, kind] of Object.entries(urls)) {
    it(`${kind}: literal and interpolated agree`, () => {
      const literal = blocksOf(rich.md(`![](${url})`))
      const interpolated = blocksOf(rich.md`![](${url})`)

      expect(literal[0]).toMatchObject({ type: kind })
      expect(interpolated).toEqual(literal)
    })

    it(`${kind}: captions agree`, () => {
      const literal = blocksOf(rich.md(`![](${url} "a *cap*")`))
      const interpolated = blocksOf(rich.md`![](${url} "a *cap*")`)

      expect(interpolated).toEqual(literal)
    })
  }

  it('infers from a partially interpolated url', () => {
    const ext = 'mp4'

    expect(blocksOf(rich.md`![](https://example.com/a.${ext})`)).toEqual(blocksOf(rich.md('![](https://example.com/a.mp4)')))
  })

  it('infers inside a blockquote', () => {
    const url = 'https://example.com/clip.mp4'

    expect(blocksOf(rich.md`> ![](${url})`)).toEqual(blocksOf(rich.md(`> ![](${url})`)))
  })

  it('keeps the kind of explicit html media tags', () => {
    const video = 'https://example.com/clip.mp4'
    const photo = 'https://example.com/pic.png'

    expect(blocksOf(rich.html`<img src="${video}"/>`)[0]).toMatchObject({ type: 'photo' })
    expect(blocksOf(rich.html`<video src="${photo}"></video>`)[0]).toMatchObject({ type: 'video' })
    expect(blocksOf(rich.html`<audio src="${photo}"></audio>`)[0]).toMatchObject({ type: 'audio' })
    expect(blocksOf(rich.html`<img src="${video}"/>`)).toEqual(blocksOf(rich.html(`<img src="${video}"/>`)))
  })
})

describe('interpolated tg:// media urls', () => {
  it('agrees with the literal form', () => {
    const url = 'tg://photo?id=1'

    expect(() => rich.md(`![](${url})`)).toThrow(/media must be its own block/)
    expect(() => rich.md`![](${url})`).toThrow(/media must be its own block/)
    expect(blocksOf(rich.md.lenient`![](${url})`)).toEqual(blocksOf(rich.md.lenient(`![](${url})`)))
  })

  it('keeps tg://emoji inline', () => {
    const url = 'tg://emoji?id=1'

    expect(blocksOf(rich.md`![](${url})`)).toEqual(blocksOf(rich.md(`![](${url})`)))
  })
})
