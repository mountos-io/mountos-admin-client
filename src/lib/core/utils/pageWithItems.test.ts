import { describe, expect, it } from 'vitest'
import { pageWithItems } from './pageWithItems.js'

describe('pageWithItems', () => {
  const pages: Record<string, { items: string[]; nextCursor: string | null }> = {
    '': { items: [], nextCursor: 's1.a' },
    's1.a': { items: [], nextCursor: 's1.b' },
    's1.b': { items: ['x'], nextCursor: 's1.c' },
    's1.c': { items: [], nextCursor: null }
  }
  const read = (seen: (string | null)[]) => async (cursor: string | null) => {
    seen.push(cursor)
    return pages[cursor ?? '']
  }

  it('goes on after an empty page that has a next cursor', async () => {
    const seen: (string | null)[] = []
    expect(await pageWithItems(read(seen), null)).toEqual({ items: ['x'], nextCursor: 's1.c' })
    expect(seen).toEqual([null, 's1.a', 's1.b'])
  })

  it('stops at the end of the list', async () => {
    expect(await pageWithItems(read([]), 's1.c')).toEqual({ items: [], nextCursor: null })
  })

  it('passes on an error, such as an abort', async () => {
    const fail = async (): Promise<{ items: string[]; nextCursor: string | null }> => { throw new Error('AbortError') }
    await expect(pageWithItems(fail, null)).rejects.toThrow('AbortError')
  })
})
