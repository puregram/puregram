import { describe, it, expect } from 'vitest'

import { Markdown } from '../../src/parse-mode'

describe('Markdown (legacy)', () => {
  it('leaves backslashes alone and escapes the four special chars', () => {
    expect(Markdown.escape('C:\\dir')).toBe('C:\\dir')
    expect(Markdown.escape('a\\*_[`')).toBe('a\\\\*\\_\\[\\`')
  })

  it('percent-encodes closing parens in link urls', () => {
    expect(Markdown.url('t', 'http://a.b/c_(d)')).toBe('[t](http://a.b/c_(d%29)')
  })
})
