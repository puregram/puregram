export interface LegacyEntity {
  type: 'italic' | 'bold' | 'text_link' | 'code' | 'pre'
  offset: number
  length: number
  url?: string
}

/** port of tdlib parse_markdown (td/telegram/MessageEntity.cpp) without link validation */
export function tdlibLegacyMarkdown (text: string) {
  const at = (index: number) => index < text.length ? text.charAt(index) : '\0'
  const entities: LegacyEntity[] = []
  let out = ''
  let offset = 0

  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i)

    if (c === '\\' && '_*`['.includes(at(i + 1)) && at(i + 1) !== '\0') {
      i++
      out += text.charAt(i)
      offset++
      continue
    }

    if (!'_*`['.includes(c)) {
      out += c
      offset++
      continue
    }

    const begin = i
    const end = c === '[' ? ']' : c
    let isPre = false

    i++

    if (c === '`' && at(i) === '`' && at(i + 1) === '`') {
      i += 2
      isPre = true
    }

    const closes = (index: number) => at(index) === end && (!isPre || (at(index + 1) === '`' && at(index + 2) === '`'))
    const entityOffset = offset

    while (i < text.length && !closes(i)) {
      out += text.charAt(i++)
      offset++
    }

    if (i === text.length) {
      throw new Error(`Can't find end of the entity starting at byte offset ${begin}`)
    }

    if (entityOffset !== offset) {
      const length = offset - entityOffset

      if (c === '_') {
        entities.push({ type: 'italic', offset: entityOffset, length })
      } else if (c === '*') {
        entities.push({ type: 'bold', offset: entityOffset, length })
      } else if (c === '[') {
        let url: string

        if (at(i + 1) !== '(') {
          url = text.slice(begin + 1, i)
        } else {
          i += 2
          url = ''

          while (i < text.length && at(i) !== ')') {
            url += text.charAt(i++)
          }
        }

        entities.push({ type: 'text_link', offset: entityOffset, length, url })
      } else {
        entities.push({ type: isPre ? 'pre' : 'code', offset: entityOffset, length })
      }
    }

    if (isPre) {
      i += 2
    }
  }

  return { text: out, entities }
}
