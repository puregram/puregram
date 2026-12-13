import ts from 'typescript'

import type { Schema, SchemaMethod, SchemaTypeRef } from '../schema-types'

import { formatModule } from './format'
import { detectWidenedMethodArgs, isRichMessageRef } from './formattable-detect'
import { versionString } from './load-schema'
import { typeRefToTs, tsExportInterface, tsExportTypeAlias, importTypeNamed } from './ts-factory'

export function emitMethods (schema: Schema) {
  const nodes: ts.Node[] = []

  const widenedArgs = detectWidenedMethodArgs(schema)
  const referencedNames = collectReferencedTypeNames(schema)
  const imports: ts.ImportDeclaration[] = []

  if (referencedNames.length > 0) {
    imports.push(importTypeNamed(referencedNames.map(n => `Telegram${n}`), './types'))
  }

  if (widenedArgs.size > 0) {
    imports.push(importTypeNamed(['Formattable'], '../formattable'))
  }

  if (schema.methods.some(m => m.arguments.some(a => isRichMessageRef(a.type)))) {
    imports.push(importTypeNamed(['RichLike'], '../rich-like'))
  }

  for (const method of schema.methods) {
    if (method.arguments.length > 0) {
      nodes.push(emitParamsInterface(method, widenedArgs.get(method.name) ?? new Set()))
    }

    nodes.push(emitMethodAlias(method))
  }

  return formatModule({
    nodes,
    imports,
    botApiVersion: versionString(schema),
    sourceUrl: schema.source.core,
    generatedAt: schema.source.fetchedAt
  })
}

function collectReferencedTypeNames (schema: Schema) {
  const names = new Set<string>()
  const walk = (ref: SchemaTypeRef): void => {
    if (ref.kind === 'reference') {
      names.add(ref.name)
    } else if (ref.kind === 'array') {
      walk(ref.of)
    } else if (ref.kind === 'union') {
      ref.of.forEach(walk)
    }
  }

  for (const m of schema.methods) {
    walk(m.returnType)

    for (const a of m.arguments) {
      walk(a.type)
    }
  }

  return [...names].sort()
}

function pascalCase (name: string) {
  return name[0]!.toUpperCase() + name.slice(1)
}

function emitParamsInterface (method: SchemaMethod, widened: ReadonlySet<string>) {
  return tsExportInterface(
    `${pascalCase(method.name)}Params`,
    method.arguments.map((a) => {
      let type = typeRefToTs(a.type)

      if (a.name === 'reply_markup') {
        // accept either the bot-api shape or any class with matching toJSON() —
        // covers Keyboard / InlineKeyboard / ForceReply / RemoveKeyboard at the call site
        type = wrapWithToJSON(type)
      } else if (isRichMessageRef(a.type)) {
        // accept a @puregram/rich `Rich` (or any RichLike) — its toJSON unwraps on serialize
        type = ts.factory.createUnionTypeNode([
          type,
          ts.factory.createTypeReferenceNode('RichLike')
        ])
      } else if (widened.has(a.name)) {
        type = ts.factory.createUnionTypeNode([
          type,
          ts.factory.createTypeReferenceNode('Formattable')
        ])
      }

      return {
        name: a.name,
        type,
        optional: !a.required,
        doc: a.description
      }
    }),
    method.description
  )
}

function wrapWithToJSON (inner: ts.TypeNode) {
  const toJSONShape = ts.factory.createTypeLiteralNode([
    ts.factory.createPropertySignature(
      undefined,
      ts.factory.createIdentifier('toJSON'),
      undefined,
      ts.factory.createFunctionTypeNode(undefined, [], inner)
    )
  ])

  return ts.factory.createUnionTypeNode([inner, toJSONShape])
}

function emitMethodAlias (method: SchemaMethod) {
  const returnType = typeRefToTs(method.returnType)

  const paramSig: ts.ParameterDeclaration[] = method.arguments.length > 0
    ? [ts.factory.createParameterDeclaration(
        undefined,
        undefined,
        ts.factory.createIdentifier('params'),
        undefined,
        ts.factory.createTypeReferenceNode(`${pascalCase(method.name)}Params`),
        undefined
      )]
    : []

  if (returnsMessageOrTrue(method)) {
    return tsExportTypeAlias(method.name, emitInlineAwareOverloads(method, returnType), method.description)
  }

  const fnType = ts.factory.createFunctionTypeNode(
    undefined,
    paramSig,
    ts.factory.createTypeReferenceNode('Promise', [returnType])
  )

  return tsExportTypeAlias(method.name, fnType, method.description)
}

export function returnsMessageOrTrue (method: SchemaMethod) {
  const args = new Set(method.arguments.map(a => a.name))

  return method.returnType.kind === 'reference' &&
    method.returnType.name === 'Message' &&
    args.has('inline_message_id') &&
    args.has('chat_id') &&
    args.has('message_id') &&
    /otherwise,?\s+True\s+is\s+returned/i.test(method.description)
}

function emitInlineAwareOverloads (method: SchemaMethod, message: ts.TypeNode) {
  const params = ts.factory.createTypeReferenceNode(`${pascalCase(method.name)}Params`)
  const signature = (type: ts.TypeNode, result: ts.TypeNode) => ts.factory.createCallSignature(
    undefined,
    [ts.factory.createParameterDeclaration(
      undefined, undefined, ts.factory.createIdentifier('params'), undefined, type, undefined
    )],
    ts.factory.createTypeReferenceNode('Promise', [result])
  )
  const literal = (...fields: [string, ts.TypeNode][]) => ts.factory.createTypeLiteralNode(
    fields.map(([name, type]) => ts.factory.createPropertySignature(undefined, name, undefined, type))
  )
  const trueType = ts.factory.createLiteralTypeNode(ts.factory.createTrue())

  return ts.factory.createTypeLiteralNode([
    signature(
      ts.factory.createIntersectionTypeNode([
        params,
        literal(['inline_message_id', ts.factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword)])
      ]),
      trueType
    ),
    signature(
      ts.factory.createIntersectionTypeNode([
        params,
        ts.factory.createTypeReferenceNode('Required', [
          ts.factory.createTypeReferenceNode('Pick', [
            params,
            ts.factory.createUnionTypeNode([
              ts.factory.createLiteralTypeNode(ts.factory.createStringLiteral('chat_id')),
              ts.factory.createLiteralTypeNode(ts.factory.createStringLiteral('message_id'))
            ])
          ])
        ])
      ]),
      message
    ),
    signature(params, ts.factory.createUnionTypeNode([message, trueType]))
  ])
}
