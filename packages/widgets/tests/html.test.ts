import { createHash } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { deflateSync, inflateSync } from 'node:zlib'

import { deflate } from 'pako'
import { Tokenizer, TokenizerMode } from 'parse5'
import { describe, expect, it, vi } from 'vitest'

import { html, js, raw, WIDGET_LIMITS, WidgetHtml, WidgetHtmlContextError, WidgetTooLargeError } from '../src'
import { CHARACTER_REFERENCE_STATES, QUOTED_VALUE_STATES, TEXT_STATES } from '../src/html'

let pool = ''

for (let index = 0; pool.length < 20_000; index += 1) {
  pool += createHash('sha256').update(String(index)).digest('hex')
}

const ofCompressedSize = (target: number) => {
  for (let length = target; length < pool.length; length += 1) {
    const candidate = raw(pool.slice(0, length))

    if (candidate.compressedBytes === target) {
      return candidate
    }
  }

  throw new Error(`no prefix compresses to ${target} bytes`)
}

describe('html', () => {
  it('escapes interpolated text', () => {
    const name = '<script>alert("x")</script> & co'

    expect(html`<b>${name}</b>`.source).toBe('<b>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; co</b>')
  })

  it('escapes quotes for attribute context', () => {
    const value = '" onclick=\'steal()\' data-x="'

    expect(html`<div title="${value}" class='${value}'></div>`.source).toBe(
      '<div title="&quot; onclick=&#39;steal()&#39; data-x=&quot;" class=\'&quot; onclick=&#39;steal()&#39; data-x=&quot;\'></div>'
    )
  })

  it('passes raw() and nested WidgetHtml through unescaped', () => {
    const inner = html`<i>${'<b>'}</i>`
    const outer = html`<p>${inner}${raw('<hr>')}</p>`

    expect(outer).toBeInstanceOf(WidgetHtml)
    expect(outer.source).toBe('<p><i>&lt;b&gt;</i><hr></p>')
  })

  it('stringifies numbers and booleans, drops null and undefined, joins arrays', () => {
    const items = ['a', '<b>', html`<br>`]

    expect(html`${1}|${true}|${false}|${null}|${undefined}|${items}|${[[2, 3]]}`.source)
      .toBe('1|true|false|||a&lt;b&gt;<br>|23')
  })

  it('counts utf-8 bytes', () => {
    expect(html`${'привет'}`.bytes).toBe(12)
  })

  it('caches compressedBytes', () => {
    const widget = html`<div>${'x'.repeat(100)}</div>`

    expect(widget.compressedBytes).toBe(deflateSync(widget.source, { level: 9 }).length)
    expect(widget.compressedBytes).toBe(widget.compressedBytes)
    expect(widget.compressedBytes).toBe(deflate(widget.source, { level: 9 }).length)
  })

  it('measures an RFC1950 zlib stream, not gzip or raw deflate', () => {
    const source = '<h3>привет</h3>'
    const compressed = deflate(source, { level: 9 })

    expect(inflateSync(compressed).toString('utf8')).toBe(source)
    expect(raw(source).compressedBytes).toBe(compressed.byteLength)
    expect([...compressed.slice(0, 2)]).toEqual([0x78, 0xda])
  })

  it('checks HTML without a Buffer global', () => {
    vi.stubGlobal('Buffer', undefined)

    try {
      expect(html`<b>${'я'}</b>`.check().ok).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

const scriptBody = (widget: WidgetHtml) => /<script[^>]*>([\s\S]*?)<\/script>/i.exec(widget.source)?.[1] ?? ''

describe('html in <script> and <style>', () => {
  it('round-trips a js() value as javascript', () => {
    const widget = html`<script>${js("O'Brien & co")}</script>`

    expect(widget.source).toBe('<script>"O\'Brien \\u0026 co"</script>')
    expect(runInNewContext(scriptBody(widget))).toBe("O'Brien & co")
  })

  it('round-trips any json value', () => {
    const value = { name: 'a\u2028b\u2029c', list: [1, true, null, '<>&'], nested: { x: 1.5 } }
    const widget = html`<script>${js(value)}</script>`

    expect(scriptBody(widget)).not.toMatch(/[<>&\u2028\u2029]/)
    expect(runInNewContext(`(${scriptBody(widget)})`)).toEqual(value)
  })

  it('keeps a </script> inside a js() value from breaking out', () => {
    const widget = html`<script>const s = ${js('</script><img src=x onerror=alert(1)>')}</script>`

    expect(widget.source.match(/<\/script/gi)).toHaveLength(1)
    expect(runInNewContext(`${scriptBody(widget)}; s`)).toBe('</script><img src=x onerror=alert(1)>')
  })

  it('refuses plain values and nested html inside <script>', () => {
    expect(() => html`<script>const n = '${"O'Brien"}'</script>`).toThrow(WidgetHtmlContextError)
    expect(() => html`<script>${1}</script>`).toThrow(/js\(value\)/)
    expect(() => html`<script>${null}</script>`).toThrow(WidgetHtmlContextError)
    expect(() => html`<script>${html`<b></b>`}</script>`).toThrow(WidgetHtmlContextError)
    expect(() => html`<script>${[js(1), 2]}</script>`).toThrow(WidgetHtmlContextError)

    try {
      html`<script>${'x'}</script>`
    } catch (error) {
      expect(error).toMatchObject({ name: 'WidgetHtmlContextError', context: 'script' })
    }
  })

  it('passes raw() through inside <script> and <style>', () => {
    expect(html`<script>${raw('go()')}</script><style>${raw('b{color:red}')}</style>`.source)
      .toBe('<script>go()</script><style>b{color:red}</style>')
    expect(html`<script>${[js(1), raw(';'), js(2)]}</script>`.source).toBe('<script>1;2</script>')
  })

  it('refuses everything but raw() inside <style>', () => {
    expect(() => html`<style>b{color:${'red'}}</style>`).toThrow(WidgetHtmlContextError)
    expect(() => html`<style>${js('red')}</style>`).toThrow(WidgetHtmlContextError)
    expect(() => html`<style>${html`b{}`}</style>`).toThrow(WidgetHtmlContextError)
  })

  it('refuses js() outside <script>', () => {
    expect(() => html`<p>${js('x')}</p>`).toThrow(WidgetHtmlContextError)
    expect(() => html`<p title="${js('x')}"></p>`).toThrow(WidgetHtmlContextError)
    expect(() => html`<style></style>${js('x')}`).toThrow(WidgetHtmlContextError)
  })

  it('tracks the context across static parts', () => {
    const widget = html`<p>${'<a>'}</p><script>
const a = ${js(1)}
const b = ${js(2)}
</script><p>${'<b>'}</p><script type="module">${js('<c>')}</script>${'<d>'}`

    expect(widget.source).toBe(
      '<p>&lt;a&gt;</p><script>\nconst a = 1\nconst b = 2\n</script><p>&lt;b&gt;</p>' +
      '<script type="module">"\\u003cc\\u003e"</script>&lt;d&gt;'
    )
  })

  it('matches tags case-insensitively', () => {
    expect(() => html`<SCRIPT>${'x'}</SCRIPT>`).toThrow(WidgetHtmlContextError)
    expect(() => html`<Style>${'x'}</sTyLe>`).toThrow(WidgetHtmlContextError)
    expect(html`<ScRiPt>${js(1)}</sCrIpT>${'<'}`.source).toBe('<ScRiPt>1</sCrIpT>&lt;')
  })

  it('leaves attribute context alone, including the attributes of <script> itself', () => {
    expect(html`<div data-x="${"a'b"}" title='${'"<'}'></div>`.source)
      .toBe('<div data-x="a&#39;b" title=\'&quot;&lt;\'></div>')
    expect(html`<script data-x="${"a'b"}">${js(1)}</script>`.source).toBe('<script data-x="a&#39;b">1</script>')
  })

  it('does not take <scripts> or <styled> for script or style', () => {
    expect(html`<scripts>${'<'}</scripts><styled>${'<'}</styled>`.source).toBe('<scripts>&lt;</scripts><styled>&lt;</styled>')
  })

  it('ignores apparent tags inside quoted attributes', () => {
    expect(html`<div title="<script>">${'safe'}</div>`.source).toBe('<div title="<script>">safe</div>')
    expect(html`<div title='<style>'>${'safe'}</div>`.source).toBe("<div title='<style>'>safe</div>")
    expect(html`<script title="> <style>">${js(1)}</script>`.source).toBe('<script title="> <style>">1</script>')
    expect(() => html`<div title="<script>">${js(1)}</div>`).toThrow(WidgetHtmlContextError)
  })

  it('ignores apparent tags in comments and bogus comments', () => {
    expect(html`<!-- <script> -->${'safe'}`.source).toBe('<!-- <script> -->safe')
    expect(html`<!-- <style> ${'<'} -->${'safe'}`.source).toBe('<!-- <style> &lt; -->safe')
    expect(html`<!bogus <script>>${'safe'}`.source).toBe('<!bogus <script>>safe')
    expect(html`<?bogus <style>>${'safe'}`.source).toBe('<?bogus <style>>safe')
    expect(() => html`<!-- <script> ${js(1)} -->`).toThrow(WidgetHtmlContextError)
  })

  it.each(['<!-->', '<!--->', '<!-- x --!>'])('honors the malformed comment ending in %s', (comment) => {
    expect(html`${raw(comment)}<script>${js(1)}</script>${'<'}`.source).toBe(`${comment}<script>1</script>&lt;`)
    expect(() => html`${raw(comment)}<script>${'unsafe'}</script>`).toThrow(WidgetHtmlContextError)
    expect(() => html`${raw(comment)}${js(1)}`).toThrow(WidgetHtmlContextError)
  })

  it.each(['textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript'])(
    'does not recognize script or style tags in <%s> text',
    (tag) => {
      const prefix = `<${tag}><script><style>`
      const suffix = `</style></script></${tag}>`

      expect(html`${raw(prefix)}${'<safe>'}${raw(suffix)}`.source).toBe(`${prefix}&lt;safe&gt;${suffix}`)
      expect(() => html`${raw(prefix)}${js(1)}${raw(suffix)}`).toThrow(WidgetHtmlContextError)
      expect(html`${raw(prefix + suffix)}<script>${js(1)}</script>`.source).toBe(`${prefix}${suffix}<script>1</script>`)
    }
  )

  it('keeps plaintext mode through apparent closing tags', () => {
    expect(html`<plaintext></plaintext><script>${'<safe>'}`.source).toBe('<plaintext></plaintext><script>&lt;safe&gt;')
    expect(() => html`<plaintext></plaintext><script>${js(1)}`).toThrow(WidgetHtmlContextError)
  })

  it('keeps script context after an end tag with a different name', () => {
    expect(html`<script>/* </scripture> */ const n = ${js(1)}</script>`.source)
      .toBe('<script>/* </scripture> */ const n = 1</script>')
    expect(() => html`<script>/* </scripture> */ const n = ${'globalThis.compromised = true'}</script>`)
      .toThrow(WidgetHtmlContextError)
    expect(() => html`<script>/* </script!> */ ${'unsafe'}</script>`).toThrow(WidgetHtmlContextError)
    expect(() => html`<style>/* </stylesheet> */ ${'unsafe'}</style>`).toThrow(WidgetHtmlContextError)
  })

  it.each(['</script>', '</ScRiPt >', '</script/>', '</script data-x=">">'])(
    'leaves script context after the genuine end tag %s',
    (endTag) => {
      expect(html`<script>${js(1)}${raw(endTag)}${'<'}`.source).toBe(`<script>1${endTag}&lt;`)
      expect(() => html`<script>${raw(endTag)}${js(1)}`).toThrow(WidgetHtmlContextError)
    }
  )

  it('leaves style context only after a genuine end tag', () => {
    expect(html`<style>${raw('b{}')}</style >${'<'}`.source).toBe('<style>b{}</style >&lt;')
    expect(() => html`<style>${raw('b{}')}</style >${js(1)}`).toThrow(WidgetHtmlContextError)
  })

  it('tracks incomplete tags, quotes and comments across interpolations', () => {
    expect(html`<scr${raw('ipt')} title="${'<style>'}">${js(1)}</scr${raw('ipt')}>${'<'}`.source)
      .toBe('<script title="&lt;style&gt;">1</script>&lt;')
    expect(html`<div title="<scr${'ipt'}>">${'safe'}</div>`.source).toBe('<div title="<script>">safe</div>')
    expect(html`<!${raw('--')} <script> --${raw('>')}${'safe'}`.source).toBe('<!-- <script> -->safe')
    expect(() => html`<script></scr${raw('ip')}${'unsafe'}t>`).toThrow(WidgetHtmlContextError)
  })

  it('tracks trusted markup and each array member before rendering the next value', () => {
    expect(html`${[raw('<script>'), js(1), raw('</script>'), '<']}`.source).toBe('<script>1</script>&lt;')
    expect(html`${raw('<style>')}${raw('b{}')}</style>${'<'}`.source).toBe('<style>b{}</style>&lt;')
    expect(() => html`${[raw('<script>'), 'unsafe', raw('</script>')]}`).toThrow(WidgetHtmlContextError)
    expect(() => html`${[html`<script>`, ['unsafe']]}`).toThrow(WidgetHtmlContextError)
  })

  it('recognizes genuine end tags in escaped script data', () => {
    expect(html`<script><!-- ${js(1)}</script>${'<'}`.source).toBe('<script><!-- 1</script>&lt;')
    expect(html`<script><!--<scripture></script>${'<'}`.source).toBe('<script><!--<scripture></script>&lt;')
    expect(() => html`<script><!-- ${'unsafe'} --></script>`).toThrow(WidgetHtmlContextError)
  })

  it('keeps script context after a double-escaped end tag', () => {
    expect(html`<script><!--<script></script>${js(1)}</script>${'<'}`.source)
      .toBe('<script><!--<script></script>1</script>&lt;')
    expect(() => html`<script><!--<script></script>${'unsafe'}</script>`).toThrow(WidgetHtmlContextError)
    expect(() => html`<script><!--<scr${raw('ipt>')}</script>${'unsafe'}</script>`).toThrow(WidgetHtmlContextError)
    expect(html`<script><!--<script>${raw('</scr')}${raw('ipt>')}${js(1)}</script>${'<'}`.source)
      .toBe('<script><!--<script></script>1</script>&lt;')
  })

  it('refuses values JSON cannot represent', () => {
    expect(() => js(undefined)).toThrow(TypeError)
    expect(() => js(() => 1)).toThrow(TypeError)
  })
})

describe('WidgetHtml.check', () => {
  it.each(['', '\0', '<b>hello\0</b>'])('rejects invalid HTML %j', (source) => {
    expect(raw(source).check()).toMatchObject({ ok: false, problems: [{ kind: 'html_invalid', severity: 'error' }] })
  })

  it('accepts the source limit and rejects one byte more', () => {
    const fits = raw('a'.repeat(WIDGET_LIMITS.htmlBytes)).check()
    const over = raw('a'.repeat(WIDGET_LIMITS.htmlBytes + 1)).check()

    expect(fits.ok).toBe(true)
    expect(over.ok).toBe(false)
    expect(over.problems.map(problem => problem.kind)).toEqual(['html_too_large'])
  })

  it('uses the official 4096-byte compressed limit', () => {
    expect(WIDGET_LIMITS.compressedHtmlBytes).toBe(4096)
  })

  it('accepts the compressed limit and rejects one byte more', () => {
    const atLimit = ofCompressedSize(WIDGET_LIMITS.compressedHtmlBytes)
    const overLimit = ofCompressedSize(WIDGET_LIMITS.compressedHtmlBytes + 1)

    expect(atLimit.compressedBytes).toBe(WIDGET_LIMITS.compressedHtmlBytes)
    expect(atLimit.check().ok).toBe(true)
    expect(atLimit.check().problems.map(problem => problem.kind)).toEqual(['compressed_near_limit'])

    expect(overLimit.compressedBytes).toBe(WIDGET_LIMITS.compressedHtmlBytes + 1)
    expect(overLimit.check().ok).toBe(false)
    expect(overLimit.check().problems.map(problem => problem.kind)).toEqual(['compressed_too_large'])
  })

  it('warns above the 3800-byte target', () => {
    const below = ofCompressedSize(WIDGET_LIMITS.compressedHtmlWarnBytes)
    const above = ofCompressedSize(WIDGET_LIMITS.compressedHtmlWarnBytes + 1)

    expect(below.check().problems).toEqual([])
    expect(above.check()).toMatchObject({ ok: true, problems: [{ kind: 'compressed_near_limit', severity: 'warning' }] })
  })

  it('flags remote resources as warnings', () => {
    const check = raw(
      '<img src="https://x.y/a.png"><link rel="stylesheet" href="https://x.y/a.css">' +
      '<style>@import url(https://x.y/b.css);.a{background:url(//x.y/c.png)}</style>'
    ).check()

    expect(check.ok).toBe(true)
    expect(check.problems.map(problem => problem.kind)).toEqual([
      'external_resource', 'external_resource', 'external_resource', 'external_resource'
    ])
  })

  it('does not flag links or data: urls', () => {
    const check = raw('<a href="https://t.me/x">x</a><img src="data:image/png;base64,AA"><b style="background:url(#g)"></b>')
      .check()

    expect(check.problems).toEqual([])
  })

  it('assertFits throws a typed error carrying the check', () => {
    const widget = raw('a'.repeat(WIDGET_LIMITS.htmlBytes + 1))

    expect(() => widget.assertFits()).toThrow(WidgetTooLargeError)

    try {
      widget.assertFits()
    } catch (error) {
      expect((error as WidgetTooLargeError).check.bytes).toBe(WIDGET_LIMITS.htmlBytes + 1)
    }

    expect(raw('<b>ok</b>').assertFits().source).toBe('<b>ok</b>')
  })
})

describe('html`` interpolation positions', () => {
  const evil = 'x onmouseover=alert(1) y'

  it.each([
    ['an unquoted attribute value', () => html`<div title=${evil}></div>`],
    ['an unquoted attribute value after a partial value', () => html`<div title=a${evil}></div>`],
    ['an attribute name', () => html`<div ${evil}></div>`],
    ['an attribute name after another attribute', () => html`<div class="a" ${evil}></div>`],
    ['directly after a quoted value', () => html`<div class="a"${evil}></div>`],
    ['a tag name', () => html`<${'script'}>`],
    ['a partial tag name', () => html`<scr${'ipt'}>`],
    ['a closing tag name', () => html`</${'div'}>`],
    ['a self-closing slash position', () => html`<br/${'>'}`],
    ['a markup declaration', () => html`<!${'--'}`]
  ])('rejects a plain value in %s', (_name, build) => {
    expect(build).toThrow(WidgetHtmlContextError)
    expect(build).toThrow(/quoted attribute value/)
  })

  it('rejects nested html in those positions too', () => {
    expect(() => html`<div ${html`onclick="x"`}></div>`).toThrow(WidgetHtmlContextError)
  })

  it('lets raw() go anywhere and ignores values that render nothing', () => {
    expect(html`<div ${raw('hidden')}></div>`.source).toBe('<div hidden></div>')
    expect(html`<div ${null} ${undefined} ${''} class=${[]}></div>`.source).toBe('<div    class=></div>')
    expect(html`<${raw('b')}>x</b>`.source).toBe('<b>x</b>')
  })

  it('keeps text, quoted attributes, comments and rcdata working', () => {
    expect(html`<p title="a${'<'}b" class='${'"'}'>${'<'}</p>`.source).toBe('<p title="a&lt;b" class=\'&quot;\'>&lt;</p>')
    expect(html`<p title="&amp;${'x'}">&${'y'}</p>`.source).toBe('<p title="&amp;x">&y</p>')
    expect(html`<!-- ${'<'} --><textarea>${'<'}</textarea><title>${'&'}</title>`.source)
      .toBe('<!-- &lt; --><textarea>&lt;</textarea><title>&amp;</title>')
    expect(html`<script>${js(1)}</script><style>${raw('a{}')}</style>${'t'}`.source).toBe('<script>1</script><style>a{}</style>t')
  })

  it.each([
    ['href', (value: string) => html`<a href="${value}">x</a>`],
    ['src', (value: string) => html`<img src='${value}'>`],
    ['action', (value: string) => html`<form action="${value}"></form>`],
    ['formaction', (value: string) => html`<button formaction="${value}"></button>`],
    ['xlink:href', (value: string) => html`<use xlink:href="${value}"/>`],
    ['upper-case name', (value: string) => html`<a HREF="${value}">x</a>`]
  ])('rejects script urls in %s', (_name, build) => {
    expect(() => build('javascript:alert(1)')).toThrow(/javascript:, vbscript: or data:/)
    expect(() => build('  JavaScript:alert(1)')).toThrow(WidgetHtmlContextError)
    expect(() => build('java\tscript:alert(1)')).toThrow(WidgetHtmlContextError)
    expect(() => build('vbscript:x')).toThrow(WidgetHtmlContextError)
    expect(() => build('data:text/html,<b>')).toThrow(WidgetHtmlContextError)
    expect(build('https://example.com/?a=<b>').source).toContain('https://example.com/?a=&lt;b&gt;')
    expect(build('/relative/javascript:path').source).toContain('/relative/javascript:path')
  })

  it('rejects a script url assembled from a prefix, pieces or a suffix', () => {
    expect(() => html`<a href="java${'script:alert(1)'}">x</a>`).toThrow(WidgetHtmlContextError)
    expect(() => html`<a href="${'java'}${'script:alert(1)'}">x</a>`).toThrow(WidgetHtmlContextError)
    expect(() => html`<a href="${'javascript'}:alert(1)">x</a>`).toThrow(WidgetHtmlContextError)
  })

  it('lets non-url attributes and trusted urls carry any text', () => {
    expect(html`<a title="${'javascript:1'}" data-x="${'data:1'}">x</a>`.source)
      .toBe('<a title="javascript:1" data-x="data:1">x</a>')
    expect(html`<a href="${raw('javascript:void(0)')}">x</a>`.source).toBe('<a href="javascript:void(0)">x</a>')
  })
})

describe('html`` attribute hardening', () => {
  it('decodes character references before the script url test', () => {
    expect(() => html`<a href="${'javascript'}&${'colon;alert(1)'}">x</a>`).toThrow(WidgetHtmlContextError)
    expect(() => html`<a href="&Tab;${'javascript:alert(1)'}">x</a>`).toThrow(WidgetHtmlContextError)
    expect(() => html`<a href="&NewLine;${'javascript:alert(1)'}">x</a>`).toThrow(WidgetHtmlContextError)
    expect(() => html`<a href="&#106;ava${'script:1'}">x</a>`).toThrow(WidgetHtmlContextError)
    expect(() => html`<a href="&#x6A;ava${'script:1'}">x</a>`).toThrow(WidgetHtmlContextError)
    expect(html`<a href="&amp;${'javascript'}">x</a>`.source).toBe('<a href="&amp;javascript">x</a>')
  })

  it.each([
    ['onclick', () => html`<a onclick="${'alert(1)'}">x</a>`],
    ['onerror', () => html`<img ONERROR='${'alert(1)'}'>`],
    ['srcdoc', () => html`<iframe srcdoc="${'<script>1</script>'}"></iframe>`]
  ])('rejects a plain value in %s', (_name, build) => {
    expect(build).toThrow(WidgetHtmlContextError)
  })

  it('lets raw() fill handlers and srcdoc', () => {
    expect(html`<a onclick="${raw('go()')}">x</a>`.source).toBe('<a onclick="go()">x</a>')
    expect(html`<a data-on="${'x'}" title="${'online'}">x</a>`.source).toBe('<a data-on="x" title="online">x</a>')
  })

  it('checks every srcset candidate and meta refresh targets', () => {
    expect(() => html`<img srcset="${'a.png 1x, javascript:alert(1) 2x'}">`).toThrow(WidgetHtmlContextError)
    expect(() => html`<img srcset="a.png 1x, ${'data:text/html,x'} 2x">`).toThrow(WidgetHtmlContextError)
    expect(html`<img srcset="${'a.png 1x, b.png 2x'}">`.source).toBe('<img srcset="a.png 1x, b.png 2x">')
    expect(() => html`<meta http-equiv="refresh" content="0; url=${'javascript:alert(1)'}">`).toThrow(WidgetHtmlContextError)
    expect(html`<meta http-equiv="refresh" content="0; url=${'/next'}">`.source).toBe('<meta http-equiv="refresh" content="0; url=/next">')
    expect(html`<p content="${'javascript:1'}">x</p>`.source).toBe('<p content="javascript:1">x</p>')
  })
})

describe('parse5 tokenizer state numbers', () => {
  const stateAfter = (input: string) => {
    const tokenizer = new Tokenizer({}, {
      onStartTag () {},
      onEndTag () {},
      onComment () {},
      onDoctype () {},
      onEof () {},
      onCharacter () {},
      onNullCharacter () {},
      onWhitespaceCharacter () {}
    })

    tokenizer.write(input, false)

    return tokenizer as unknown as { state: number, returnState: number }
  }

  it('matches the constants html`` relies on', () => {
    expect([TokenizerMode.DATA, TokenizerMode.RCDATA, TokenizerMode.RAWTEXT, TokenizerMode.SCRIPT_DATA, TokenizerMode.PLAINTEXT])
      .toEqual([0, 1, 2, 3, 4])
    expect(stateAfter('a').state).toBe(0)
    expect(stateAfter('<').state).toBe(5)
    expect(stateAfter('</').state).toBe(6)
    expect(stateAfter('<a').state).toBe(7)
    expect(stateAfter('<a ').state).toBe(31)
    expect(stateAfter('<a b').state).toBe(32)
    expect(stateAfter('<a b=').state).toBe(34)
    expect(stateAfter('<a b="').state).toBe(35)
    expect(stateAfter("<a b='").state).toBe(36)
    expect(stateAfter('<a b=c').state).toBe(37)
    expect(stateAfter('<a b="c"').state).toBe(38)
    expect(stateAfter('<a /').state).toBe(39)
    expect(stateAfter('<!').state).toBe(41)
    expect(stateAfter('<!-- x').state).toBe(44)
    expect(stateAfter('<?x').state).toBe(40)
    expect(stateAfter('&').state).toBe(71)
    expect(stateAfter('&').returnState).toBe(0)
    expect(stateAfter('<a b="&').state).toBe(71)
    expect(stateAfter('<a b="&').returnState).toBe(35)
    expect(stateAfter("<a b='&").returnState).toBe(36)
    expect([...TEXT_STATES].some(code => [5, 6, 7, 31, 32, 33, 34, 35, 36, 37, 38, 39, 41].includes(code))).toBe(false)
    expect(QUOTED_VALUE_STATES.get(35)).toBe('"')
    expect(QUOTED_VALUE_STATES.get(36)).toBe("'")
    expect(CHARACTER_REFERENCE_STATES.has(71)).toBe(true)
  })
})
