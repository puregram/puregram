import { describe, expect, it } from 'vitest'

import { defineAsyncFilter, defineFilter } from '../src/filter-runtime'

describe('defineFilter', () => {
  it('lets one predicate back several filters', () => {
    const predicate = () => true
    const a = defineFilter('a', predicate, { kinds: ['message'] })
    const b = defineFilter('b', predicate, { kinds: ['callback_query'] })

    expect(a.name).toBe('a')
    expect(a.kinds).toEqual(['message'])
    expect(b.name).toBe('b')
    expect(b.kinds).toEqual(['callback_query'])
  })

  it('leaves the original predicate untouched', () => {
    const predicate = () => true

    defineFilter('a', predicate, { kinds: ['message'] })

    expect(predicate.name).toBe('predicate')
    expect('kinds' in predicate).toBe(false)
    expect('and' in predicate).toBe(false)
  })

  it('shares predicates with async filters', () => {
    const predicate = () => Promise.resolve(true)

    expect(() => {
      defineAsyncFilter('x', predicate, { kinds: ['message'] })
      defineAsyncFilter('y', predicate, { kinds: ['message'] })
    }).not.toThrow()
  })
})
