import type { Entity } from '../../src/formatted'

interface Open {
  type: 'bold' | 'italic' | 'underline' | 'strikethrough' | 'spoiler' | 'text_link' | 'code' | 'pre'
  language?: string | undefined
  offset: number
  begin: number
}

const RESERVED = '_*[]()~`>#+-=|{}.!\n'

/** port of tdlib parse_markdown_v2 (td/telegram/MessageEntity.cpp), inline entities only */
function parseMarkdownV2 (source: string) {
  const text = source
  const at = (index: number) => index < text.length ? text.charAt(index) : '\0'
  const entities: Entity[] = []
  const stack: Open[] = []
  let out = ''
  let offset = 0

  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i)

    if (c === '\\' && at(i + 1).charCodeAt(0) > 0 && at(i + 1).charCodeAt(0) <= 126) {
      i++
      offset += 1
      out += text.charAt(i)
      continue
    }

    const top = stack[stack.length - 1]
    const reserved = top !== undefined && (top.type === 'code' || top.type === 'pre') ? '`' : RESERVED

    if (!reserved.includes(c)) {
      offset += 1
      out += c
      continue
    }

    const isEnd = (() => {
      if (top === undefined) {
        return false
      }

      switch (top.type) {
        case 'bold': return c === '*'
        case 'italic': return c === '_' && at(i + 1) !== '_'
        case 'code': return c === '`'
        case 'pre': return c === '`' && at(i + 1) === '`' && at(i + 2) === '`'
        case 'text_link': return c === ']'
        case 'underline': return c === '_' && at(i + 1) === '_'
        case 'strikethrough': return c === '~'
        case 'spoiler': return c === '|' && at(i + 1) === '|'
      }
    })()

    if (!isEnd) {
      let type: Open['type']
      let language: string | undefined

      switch (c) {
        case '_':
          if (at(i + 1) === '_') {
            type = 'underline'
            i++
          } else {
            type = 'italic'
          }

          break
        case '*': type = 'bold'; break
        case '~': type = 'strikethrough'; break
        case '|':
          if (at(i + 1) !== '|') {
            throw new Error('Character \'|\' is reserved and must be escaped with the preceding \'\\\'')
          }

          i++
          type = 'spoiler'
          break
        case '[': type = 'text_link'; break
        case '`':
          if (at(i + 1) === '`' && at(i + 2) === '`') {
            i += 3
            type = 'pre'
            let languageEnd = i

            while (!/\s/.test(at(languageEnd)) && at(languageEnd) !== '`') {
              languageEnd++
            }

            if (i !== languageEnd && languageEnd < text.length && at(languageEnd) !== '`') {
              language = text.slice(i, languageEnd)
              i = languageEnd
            }

            if (at(i) === '\n' || at(i) === '\r') {
              if ((at(i + 1) === '\n' || at(i + 1) === '\r') && at(i) !== at(i + 1)) {
                i += 2
              } else {
                i++
              }
            }

            i--
          } else {
            type = 'code'
          }

          break
        case '\n':
          offset += 1
          out += '\n'
          continue
        default:
          throw new Error(`Character '${c}' is reserved and must be escaped with the preceding '\\'`)
      }

      stack.push({ type, language, offset, begin: out.length })
      continue
    }

    const open = stack[stack.length - 1] as Open
    let url: string | undefined
    let skip = offset === open.offset

    switch (open.type) {
      case 'underline':
      case 'spoiler':
        i++
        break
      case 'pre':
        i += 2
        break
      case 'text_link': {
        if (at(i + 1) !== '(') {
          url = out.slice(open.begin)
        } else {
          i += 2
          url = ''

          while (i < text.length && at(i) !== ')') {
            if (at(i) === '\\' && at(i + 1).charCodeAt(0) > 0 && at(i + 1).charCodeAt(0) <= 126) {
              url += at(i + 1)
              i += 2
              continue
            }

            url += text.charAt(i++)
          }

          if (at(i) !== ')') {
            throw new Error('Can\'t find end of a URL')
          }
        }

        if (url === '') {
          skip = true
        }

        break
      }
    }

    if (!skip) {
      const entity: Entity = { type: open.type === 'pre' && open.language !== undefined ? 'pre' : open.type, offset: open.offset, length: offset - open.offset }

      if (url !== undefined) {
        entity.url = url
      }

      if (open.language !== undefined) {
        entity.language = open.language
      }

      entities.push(entity)
    }

    stack.pop()
  }

  if (stack.length > 0) {
    throw new Error(`Can't find end of ${stack[stack.length - 1]?.type} entity`)
  }

  return { text: out, entities }
}

/** port of clean_input_string_with_entities for the cases the serializer can produce: drops \r and re-bases entities */
function stripCarriageReturns (text: string, entities: Entity[]) {
  const shift: number[] = []
  let skipped = 0
  let out = ''

  for (let i = 0; i < text.length; i++) {
    shift.push(skipped)

    if (text.charAt(i) === '\r') {
      skipped++
    } else {
      out += text.charAt(i)
    }
  }

  shift.push(skipped)

  const cleaned = entities
    .map((e) => {
      const start = e.offset - shift[e.offset]!
      const end = e.offset + e.length - shift[e.offset + e.length]!

      return { ...e, offset: start, length: end - start }
    })
    .filter(e => e.length > 0)

  return { text: out, entities: cleaned }
}

/** what telegram delivers for a MarkdownV2 string: parseTextEntities, then the \r stripping send does */
export function tdlibMarkdownV2 (source: string) {
  const parsed = parseMarkdownV2(source)

  return stripCarriageReturns(parsed.text, parsed.entities)
}
