import { vi } from 'vitest'

type QueryResult = { data?: unknown; error?: unknown; count?: number }

/**
 * Minimal fake of the Supabase JS query builder for route tests. Each call to `.from()`
 * consumes the next entry in `results`, in call order — tests list results in the same
 * sequence the route under test issues queries. Every chainable method (`select`, `eq`, ...)
 * returns the same builder; terminal calls (`single`, `maybeSingle`, or awaiting the chain
 * directly) resolve to that entry's `{ data, error, count }`.
 */
export function createSupabaseMock(results: QueryResult[], rpcResults: QueryResult[] = []) {
  let call = 0
  const from = vi.fn(() => {
    const result = results[call] ?? { data: null, error: null }
    call += 1
    const builder: Record<string, unknown> = {}
    const chain = () => builder
    for (const method of [
      'select',
      'insert',
      'update',
      'delete',
      'upsert',
      'eq',
      'neq',
      'in',
      'is',
      'not',
      'or',
      'order',
      'gte',
      'limit',
    ]) {
      builder[method] = vi.fn(chain)
    }
    builder.single = vi.fn(() => Promise.resolve(result))
    builder.maybeSingle = vi.fn(() => Promise.resolve(result))
    builder.then = (onFulfilled: (value: QueryResult) => unknown) =>
      Promise.resolve(result).then(onFulfilled)
    return builder
  })

  let rpcCall = 0
  const rpc = vi.fn(() => {
    const result = rpcResults[rpcCall] ?? { data: null, error: null }
    rpcCall += 1
    return Promise.resolve(result)
  })

  return { from, rpc }
}
