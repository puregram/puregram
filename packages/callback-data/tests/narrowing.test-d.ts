import type { Filter } from '@puregram/api'
import { expectTypeOf, it } from 'vitest'

import { defineCallbackData } from '../src'

type Payload<C> = C extends { filter: Filter<unknown, { payload: infer P }> } ? P : never

it('keeps earlier .with narrowing when a field is added afterwards', () => {
  const cd = defineCallbackData('w').literal('a', ['x', 'y'] as const).with({ a: ['x'] as const }).string('b')

  expectTypeOf<Payload<typeof cd>['a']>().toEqualTypeOf<'x'>()
  expectTypeOf<Payload<typeof cd>['b']>().toEqualTypeOf<string>()
})
