import type { Entity } from '../formatted'

/** a tag span — start/end positions, the entity that introduced it, and any nested children */
export interface TagNode {
  start: number
  end: number
  entity: Entity
  children: TagNode[]
}

interface Piece {
  start: number
  end: number
  entity: Entity
}

/**
 * builds a tag tree where an entity stays whole while it nests inside another one;
 * an entity is split only where it partially overlaps its container (starts inside it and ends past it),
 * so reverse parsing reproduces the original entity set
 */
export function layout (text: string, entities: readonly Entity[]) {
  const roots: TagNode[] = []
  const order = new Map<Entity, number>()

  entities.forEach((e, i) => order.set(e, i))

  const queue: Piece[] = []

  for (const e of entities) {
    const start = Math.max(0, e.offset)
    const end = Math.min(text.length, e.offset + e.length)

    if (start < end) {
      queue.push({ start, end, entity: e })
    }
  }

  const compare = (a: Piece, b: Piece) => {
    if (a.start !== b.start) {
      return a.start - b.start
    }

    if (a.end !== b.end) {
      return b.end - a.end
    }

    return (order.get(a.entity) ?? 0) - (order.get(b.entity) ?? 0)
  }

  queue.sort(compare)

  const stack: TagNode[] = []

  while (queue.length > 0) {
    const piece = queue.shift() as Piece

    while (stack.length > 0 && piece.start >= (stack[stack.length - 1] as TagNode).end) {
      stack.pop()
    }

    const parent = stack[stack.length - 1]
    let { end } = piece

    if (parent !== undefined && end > parent.end) {
      const rest: Piece = { start: parent.end, end, entity: piece.entity }
      const at = queue.findIndex(q => compare(rest, q) < 0)

      queue.splice(at === -1 ? queue.length : at, 0, rest)
      end = parent.end
    }

    const node: TagNode = { start: piece.start, end, entity: piece.entity, children: [] }

    if (parent === undefined) {
      roots.push(node)
    } else {
      parent.children.push(node)
    }

    stack.push(node)
  }

  return roots
}
