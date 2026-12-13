import { replaceChars } from './escape'

const wrapEscaping = (source: string, delimiter: string, wrap: (part: string) => string) => (
  source === ''
    ? wrap('')
    : source.split(delimiter).map(part => part === '' ? '' : wrap(part)).join(`\\${delimiter}`)
)

const wrapLink = (source: string, target: string) => (
  source.split(']').map(part => part === '' ? '' : `[${part}](${target})`).join(']')
)

/** markdown parse mode */
export class Markdown {
  static parseMode = 'Markdown' as const

  get [Symbol.toStringTag] () {
    return this.constructor.name
  }

  /** @deprecated use `Markdown.escape` instead */
  static raw (source: string) {
    return Markdown.escape(source)
  }

  /** escape all the danger characters */
  static escape (source: string) {
    return replaceChars(source, ['*', '_', '[', '`'])
  }

  /** bold text */
  static bold (source: string, escape = true) {
    return escape ? wrapEscaping(source, '*', part => `*${part}*`) : `*${source}*`
  }

  /** italic text */
  static italic (source: string, escape = true) {
    return escape ? wrapEscaping(source, '_', part => `_${part}_`) : `_${source}_`
  }

  /** uRL with text */
  static url (source: string, link: string, escape = true) {
    const target = escape ? link.replace(/\)/g, '%29') : link

    return escape ? wrapLink(source, target) : `[${source}](${target})`
  }

  /** mention the user */
  static mention (source: string, id: number | string, escape = true) {
    const target = `tg://user?id=${id}`

    return escape ? wrapLink(source, target) : `[${source}](${target})`
  }

  /** preformatted code */
  static code (source: string, escape = true) {
    return escape ? wrapEscaping(source, '`', part => `\`${part}\``) : `\`${source}\``
  }

  /** preformatted code */
  static pre (source: string, language?: string) {
    const quotes = '```'

    return `${quotes}${language ?? ''}\n${source}\n${quotes}`
  }
}
