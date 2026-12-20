import { score } from './mods/policy.mjs'
// TxStreet's forecast reserves 2,000 vB per candidate for the coinbase and
// block overhead. Packing in weight units preserves fractional virtual bytes.
const room = 3992000
const compare = (a, b) => b.fee - a.fee || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

// Only dependent packages need a changing priority. The much larger list
// of independent rows stays in fee order. Ignore stale entries after a bid
// changes, for example when two children share a low-fee parent.
function packageQueue(rows) {
  const heap = []
  const ahead = (a, b) => a.fee > b.fee || (a.fee === b.fee && compare(rows[a.i], rows[b.i]) < 0)
  function bid(pkg, fee) {
    const entry = { i: pkg.i, pkg, fee }
    pkg.bid = entry
    let i = heap.length
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (!ahead(entry, heap[parent])) break
      heap[i] = heap[parent]
      i = parent
    }
    heap[i] = entry
  }
  function pop() {
    const first = heap[0],
      tail = heap.pop()
    if (heap.length) {
      let i = 0
      while (i * 2 + 1 < heap.length) {
        let child = i * 2 + 1
        if (child + 1 < heap.length && ahead(heap[child + 1], heap[child])) child++
        if (!ahead(heap[child], tail)) break
        heap[i] = heap[child]
        i = child
      }
      heap[i] = tail
    }
    return first.pkg
  }
  function peek() {
    while (heap.length && heap[0].pkg.bid !== heap[0]) pop()
    return heap[0]
  }
  return { bid, pop, peek, ahead }
}

// Return compact row indices from the pool worker. The UI can request more
// or fewer blocks without a round trip or changing earlier rosters.
export function bitcoinPlan(pool, max = 30) {
  // Optional policy bids only affect candidate selection. The block and
  // the inspector continue to show measured fee rates.
  const rows = pool.policy
    ? pool.rows.map((r) => ({ ...r, fee: score(pool.policy, r, r.fee, undefined) }))
    : pool.rows
  if (!rows.length || max < 1) return []
  const weights = new Uint32Array(rows.length)
  const index = new Map()
  const order = []
  let sorted = true
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i],
      w = Math.ceil(r.vsize * 4)
    if (
      !Number.isFinite(w) ||
      w <= 0 ||
      w > room ||
      !Number.isFinite(r.fee) ||
      r.fee < 0 ||
      index.has(r.id)
    )
      continue
    if (order.length && compare(rows[order[order.length - 1]], r) > 0) sorted = false
    weights[i] = w
    index.set(r.id, i)
    order.push(i)
  }
  if (!sorted) order.sort((a, b) => compare(rows[a], rows[b]))
  const queue = packageQueue(rows)
  const dependents = new Map()
  const single = []
  let pending
  for (const i of order) {
    if (!rows[i].parents?.length) {
      single.push(i)
      continue
    }
    // An unresolved pending parent or cycle blocks the child. A parent
    // no longer in the mempool consumes no space in a future block.
    const seen = new Set(),
      visiting = new Set(),
      members = []
    let total = 0,
      paid = 0
    function visit(j) {
      if (seen.has(j)) return true
      if (visiting.has(j) || visiting.size >= 100 || seen.size >= 500) return false
      visiting.add(j)
      for (const id of rows[j].parents ?? []) {
        const parent = index.get(id)
        if (parent == null) {
          pending ??= new Set(pool.ids)
          if (pending.has(id)) return false
        } else if (!visit(parent)) return false
      }
      visiting.delete(j)
      seen.add(j)
      members.push(j)
      total += weights[j]
      paid += weights[j] * rows[j].fee
      return true
    }
    if (!visit(i)) continue
    if (members.length === 1) {
      single.push(i)
      continue
    }
    const pkg = { i, members, weight: total, paid, first: 0 }
    for (const j of members)
      if (j !== i) {
        if (!dependents.has(j)) dependents.set(j, [])
        dependents.get(j).push(pkg)
      }
    queue.bid(pkg, paid / total)
  }
  const blocks = []
  const assigned = new Uint8Array(rows.length)
  const changed = new Set()
  function put(j, k) {
    if (assigned[j]) return
    assigned[j] = 1
    blocks[k].positions.push(j)
    const children = dependents.get(j)
    if (!children) return
    for (const pkg of children) {
      if (assigned[pkg.i]) continue
      pkg.first = Math.max(pkg.first, k)
      pkg.weight -= weights[j]
      pkg.paid -= weights[j] * rows[j].fee
      changed.add(pkg)
    }
  }
  let cursor = 0
  while (true) {
    const group = queue.peek()
    if (group && assigned[group.i]) {
      queue.pop()
      continue
    }
    while (cursor < single.length && assigned[single[cursor]]) cursor++
    const next = single[cursor]
    if (next == null && !group) break
    const pkg =
      group && (next == null || queue.ahead(group, { i: next, fee: rows[next].fee }))
        ? queue.pop()
        : undefined
    if (!pkg) cursor++
    const weight = pkg?.weight ?? weights[next]
    if (weight > room) continue
    for (let k = pkg?.first ?? 0; k < max; k++) {
      const block = (blocks[k] ??= { weight: 0, positions: [] })
      if (block.weight + weight > room) continue
      block.weight += weight
      if (pkg) for (const j of pkg.members) put(j, k)
      else put(next, k)
      // Reprice only affected descendants, once per placement. Parents
      // already in an earlier block cannot subsidize a cheap child twice.
      for (const child of changed)
        if (!assigned[child.i]) queue.bid(child, child.paid / child.weight)
      changed.clear()
      break
    }
  }
  return blocks.map((b) => {
    const rates = b.positions.map((i) => pool.rows[i].fee).sort((a, b) => a - b)
    const mid = rates.length >> 1
    return {
      positions: Uint32Array.from(b.positions),
      load: b.weight / 4000000,
      median: (rates[mid] + rates[(rates.length - 1) >> 1]) / 2,
    }
  })
}

/** @returns {{count:number, ids:string[],load:number,median:number}[]} */
export function bitcoinForecast(pool, max = 5) {
  const plan = pool.plan ?? bitcoinPlan(pool, max)
  return plan.slice(0, max).map(({ positions, load, median }) => ({
    count: positions.length,
    ids: Array.from(positions, (i) => pool.rows[i].id),
    load,
    median,
  }))
}
