import { describe, expect, it } from 'vitest'

import { composeKey, defaultGetStorageKey } from '../src/key'
import type { AnyUpdate } from '../src/types'

const u = <T>(value: T) => value as unknown as AnyUpdate

describe('defaultGetStorageKey', () => {
  it('prefers from.id', () => {
    expect(defaultGetStorageKey(u({ from: { id: 1 }, senderChat: { id: 2 }, chat: { id: 3 } }))).toBe('1')
  })

  it('falls back to senderChat.id when from is absent', () => {
    expect(defaultGetStorageKey(u({ senderChat: { id: 2 }, chat: { id: 3 } }))).toBe('2')
  })

  it('keys anonymous admins and linked-channel posts by senderChat', () => {
    expect(defaultGetStorageKey(u({ from: { id: 1087968824 }, senderChat: { id: -100 }, chat: { id: -100 } }))).toBe('-100')
    expect(defaultGetStorageKey(u({ from: { id: 777000 }, senderChat: { id: -200 }, chat: { id: -300 } }))).toBe('-200')
  })

  it('keys posts made on behalf of a channel by senderChat', () => {
    expect(defaultGetStorageKey(u({ from: { id: 136817688 }, senderChat: { id: -400 }, chat: { id: -500 } }))).toBe('-400')
  })

  it('keeps the shared account id when no senderChat is present', () => {
    expect(defaultGetStorageKey(u({ from: { id: 777000 }, chat: { id: 3 } }))).toBe('777000')
  })

  it('falls back to chat.id when from and senderChat are absent', () => {
    expect(defaultGetStorageKey(u({ chat: { id: 3 } }))).toBe('3')
  })

  it('returns undefined when nothing resolves', () => {
    expect(defaultGetStorageKey(u({ kind: 'orphan' }))).toBeUndefined()
  })

  it('coerces numeric and string ids to string', () => {
    expect(defaultGetStorageKey(u({ from: { id: 42 } }))).toBe('42')
    expect(defaultGetStorageKey(u({ from: { id: 'abc' } }))).toBe('abc')
  })
})

describe('composeKey', () => {
  it('uses `default` bucket when none supplied', () => {
    expect(composeKey('1')).toBe('default:1')
  })

  it('uses the supplied bucket', () => {
    expect(composeKey('1', 'pay')).toBe('pay:1')
  })
})
