// Only link blocks on the current branch. Backfill never enters the live
// observation history used for transaction tracking and projections.
export function linkedBlocks(recent, cache, limit) {
  const blocks = recent.slice(0, 1)
  if (!blocks.length) return blocks
  while (blocks.length < limit) {
    const last = blocks.at(-1)
    const parent = recent.find((b) => b.id === last.parent) ?? cache.get(last.parent)
    if (!parent || parent.height !== last.height - 1) break
    blocks.push(parent)
  }
  return blocks
}

export function blockAge(timestamp, now) {
  const age = Math.max(0, Math.floor(now / 1000) - timestamp)
  if (age < 60) return age + 's ago'
  if (age < 3600) return Math.floor(age / 60) + 'm ago'
  if (age < 86400) return Math.floor(age / 3600) + 'h ago'
  return Math.floor(age / 86400) + 'd ago'
}
