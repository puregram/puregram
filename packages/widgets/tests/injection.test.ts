import { describe, expect, it } from 'vitest'

import { html, WidgetHtmlContextError } from '../src'

const refused = (build: () => unknown) => expect(build).toThrow(WidgetHtmlContextError)

describe('html`` refuses plain values that could change markup', () => {
  const payloads = ['" onmouseover="x', "' onfocus='x", '><script>x</script>', 'x onload=y', '/><img src=x onerror=y>', '\u0000']

  it('in unquoted attribute values', () => {
    for (const value of payloads) {
      refused(() => html`<a title=${value}>`)
      refused(() => html`<a title = ${value}>`)
    }
  })

  it('in tag names, attribute names and between attributes', () => {
    for (const value of payloads) {
      refused(() => html`<${value}>`)
      refused(() => html`</${value}>`)
      refused(() => html`<a ${value}>`)
      refused(() => html`<a b="c" ${value}>`)
      refused(() => html`<a b=c${value}>`)
      refused(() => html`<a b="c"${value}>`)
    }
  })

  it('in handler, srcdoc and script url attributes under any casing or spacing', () => {
    refused(() => html`<a ONCLICK="${'x'}">`)
    refused(() => html`<iframe SrcDoc="${'x'}">`)
    refused(() => html`<a HREF="${'JaVa\tScRiPt:alert(1)'}">`)
    expect(html`<a href="${'&#x6A;avascript:alert(1)'}">`.source).toBe('<a href="&amp;#x6A;avascript:alert(1)">')
    refused(() => html`<a href='  ${'javascript'}:x'>`)
    refused(() => html`<form><button formaction="${'javascript:x'}">`)
    refused(() => html`<svg><a xlink:href="${'javascript:x'}">`)
    refused(() => html`<object data="${'data:text/html,x'}">`)
    refused(() => html`<embed src="${'javascript:x'}">`)
  })

  it('in comments, tag-like text and cdata cannot be closed early', () => {
    const out = html`<!-- ${'--><script>x</script>'} -->`.source

    expect(out).not.toContain('<script>')
    expect(html`<p>${'<script>x</script>'}</p>`.source).toBe('<p>&lt;script&gt;x&lt;/script&gt;</p>')
  })

  it('in quoted attributes cannot close the quote', () => {
    expect(html`<a title="${'" onmouseover="x'}">`.source).toBe('<a title="&quot; onmouseover=&quot;x">')
    expect(html`<a title='${"' onmouseover='x"}'>`.source).toBe('<a title=\'&#39; onmouseover=&#39;x\'>')
  })
})
