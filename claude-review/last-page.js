// Returns the number of pages needed to show all items.
export function pageCount(items, pageSize) {
  return Math.floor(items.length / pageSize);
}
