// The cap is a ceiling, not the expected price paid.
export function tipAt(t, base) {
  return Math.min(t.priority ?? Infinity, (t.cap ?? t.fee) - base)
}
export function busStats(rows, base) {
  const tips = rows.map((t) => tipAt(t, base)).sort((a, b) => a - b)
  const mid = Math.floor(tips.length / 2)
  return {
    median: tips.length ? (tips[mid] + tips[Math.floor((tips.length - 1) / 2)]) / 2 : null,
    value: rows.reduce((n, t) => n + BigInt(t.amount), 0n).toString(),
    senders: new Set(rows.map((t) => t.from).filter(Boolean)).size,
  }
}

// A skipped height or a competing branch can't settle an earlier prediction.
export function compareBus(block, history, ids) {
  const next = history.find((b) => b.parent === block.id && b.height === block.height + 1)
  if (!next || !ids.length) return null
  const included = new Set(next.rows.map((t) => t.id))
  const missing = new Set(ids.filter((id) => !included.has(id)))
  return { next, missing, landed: ids.length - missing.size }
}
