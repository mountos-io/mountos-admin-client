/**
 * Reads pages from `cursor` until one has an item or the list ends. A search page can
 * be empty and have a next cursor, so an empty page is not the end of the list.
 */
export async function pageWithItems<P extends { items: unknown[]; nextCursor: string | number | null }>(
  read: (cursor: P['nextCursor']) => Promise<P>,
  cursor: P['nextCursor']
): Promise<P> {
  for (;;) {
    const page = await read(cursor)
    if (page.items.length > 0 || page.nextCursor == null) return page
    cursor = page.nextCursor
  }
}
