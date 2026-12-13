import type { Schema } from '../schema-types'

import { emitApiMethods } from './emit-api-methods'
import { emitDispatch } from './emit-dispatch'
import { emitEnums } from './emit-enums'
import { emitFactories } from './emit-factories'
import { emitFilterTypes } from './emit-filter-types'
import { emitFilters } from './emit-filters'
import { emitFormattableFields } from './emit-formattable-fields'
import { emitInspect } from './emit-inspect'
import { emitMethodParams } from './emit-method-params'
import { emitMethods } from './emit-methods'
import { emitServiceEvents } from './emit-service-events'
import { emitShortcuts } from './emit-shortcuts'
import { emitStructures } from './emit-structures'
import { emitTypes } from './emit-types'
import { emitUpdates } from './emit-updates'
import { emitWebhookReplySafe } from './emit-webhook-reply-safe'

export const generatedFiles: [string, (schema: Schema) => string][] = [
  ['inspect.ts', emitInspect],
  ['types.ts', emitTypes],
  ['methods.ts', emitMethods],
  ['method-params.ts', emitMethodParams],
  ['api-methods.ts', emitApiMethods],
  ['enums.ts', emitEnums],
  ['structures.ts', emitStructures],
  ['updates.ts', emitUpdates],
  ['shortcuts.ts', emitShortcuts],
  ['service-events.ts', emitServiceEvents],
  ['factories.ts', emitFactories],
  ['formattable-fields.ts', emitFormattableFields],
  ['filters.ts', emitFilters],
  ['filter-types.ts', emitFilterTypes],
  ['dispatch.ts', emitDispatch],
  ['webhook-reply-safe.ts', emitWebhookReplySafe]
]
