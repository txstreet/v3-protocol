import { score } from './mods/policy.mjs'
import { tipAt } from './insights.mjs'
import { gasModel } from './gasEstimate.mjs'
// IDs represent one provider's whole snapshot. Never infer confirmations from
// removals. Transactions can also be replaced, dropped or absent on another node.
export function bitcoinIDs(previous, packet, rows = []) {
  if (packet.base && previous?.at !== packet.base) throw Error('Snapshot gap')
  // Changes are coalesced. An ID can arrive and leave between browser polls.
  // Build small lookup tables for the edits instead of rehashing 100k+ IDs
  // into a fresh Set on every frame of the feed.
  const added = new Set(packet.ids ?? [])
  const removed = new Set(packet.removed ?? [])
  const missing = new Set(rows.map((r) => r.id))
  const ids = []
  if (packet.base)
    for (const id of previous.ids) {
      if (removed.has(id)) continue
      added.delete(id)
      missing.delete(id)
      ids.push(id)
    }
  for (const id of added) {
    missing.delete(id)
    ids.push(id)
  }
  if (ids.length !== packet.total || missing.size) throw Error('Incomplete pool')
  return ids
}
// Use integer wei for the fee update at the confirmed head.
export function nextBase(base, used, limit) {
  const target = Math.floor(limit / 2)
  if (!target || !Number.isSafeInteger(used)) return base
  const wei = BigInt(Math.round(base * 1e9))
  const diff = Number((wei * BigInt(Math.abs(used - target))) / BigInt(target) / 8n)
  return Math.max(0, Number(wei) + (used > target ? Math.max(1, diff) : -diff)) / 1e9
}
// A max heap of eligible sender heads. Reinsert the next nonce after every
// inclusion so it competes with all other senders at the current base fee.
function readyQueue(groups, base, policy) {
  const heap = []
  const ahead = (a, b) => a.tip > b.tip || (a.tip === b.tip && a.row.id < b.row.id)
  function push(group) {
    const row = group.rows[group.cursor]
    const entry = { group, row, tip: tipAt(row, base) }
    if (entry.tip < 0) return
    if (policy) entry.tip = score(policy, row, entry.tip, base)
    let i = heap.length
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (!ahead(entry, heap[parent])) break
      heap[i] = heap[parent]
      i = parent
    }
    heap[i] = entry
  }
  for (const group of groups) push(group)
  function pop() {
    const first = heap[0],
      last = heap.pop()
    if (heap.length) {
      let i = 0
      while (i * 2 + 1 < heap.length) {
        let child = i * 2 + 1
        if (child + 1 < heap.length && ahead(heap[child + 1], heap[child])) child++
        if (ahead(last, heap[child])) break
        heap[i] = heap[child]
        i = child
      }
      heap[i] = last
    }
    return first
  }
  return { push, pop }
}
/** @param {import('./mempool').Pool['policy']} [policy] */
export function gasBuses(rows, block, max = 25, policy) {
  const { limit, used, baseFee = 0 } = block
  if (!limit) return []
  let fallback
  const groups = new Map()
  const floors = senderFloors([block])
  for (const r of rows) {
    const key = r.from?.toLowerCase() || r.id
    const expected = Math.max(floors.get(key) ?? 0, r.accountNonce ?? 0)
    if ((r.nonce ?? 0) < expected) continue
    if (!groups.has(key)) groups.set(key, { key, rows: [], cursor: 0 })
    groups.get(key).rows.push(r)
  }
  for (const group of groups.values()) {
    group.rows.sort((a, b) => (a.nonce ?? 0) - (b.nonce ?? 0))
    const first = group.rows[0]
    // A high tip cannot skip an absent predecessor. Older providers may
    // omit accountNonce, so fall back to the recent block evidence.
    const expected = Math.max(floors.get(group.key) ?? 0, first.accountNonce ?? 0)
    if ((first.accountNonce != null || floors.has(group.key)) && (first.nonce ?? 0) !== expected)
      groups.delete(group.key)
  }
  const buses = []
  let occupiedThrough = 0
  let base = nextBase(baseFee, used, limit)
  for (let i = 0; i < max && groups.size; i++) {
    const ready = readyQueue(groups.values(), base, policy)
    const ids = []
    let gas = 0
    while (gas + 21000 <= limit) {
      const entry = ready.pop()
      if (!entry) break
      const { group, row: r } = entry
      // A call must be able to start with its entire gas limit. Unused
      // gas becomes available to the next call after execution.
      if (r.gas < 21000 || gas + r.gas > limit) continue
      const estimate = r.estimatedGas ?? (fallback ??= gasModel([block]))(r).estimatedGas
      gas += Math.min(r.gas, Math.max(21000, Math.round(estimate)))
      ids.push(r.id)
      const next = group.rows[++group.cursor]
      if (!next || (next.nonce ?? 0) !== (r.nonce ?? 0) + 1) groups.delete(group.key)
      else ready.push(group)
    }
    // Model the observed pool with no future arrivals. A quiet block can
    // lower the fee enough to unlock a sender and its consecutive nonces.
    // Preserve its height even when the first affordable block is later.
    const following = nextBase(base, gas, limit)
    if (!ids.length && following === base) break
    buses.push({ count: ids.length, load: gas / limit, base, gas, ids })
    if (ids.length) occupiedThrough = buses.length
    base = following
  }
  // Never draw a tail of empty vehicles for unreachable fee caps.
  buses.length = occupiedThrough
  return buses
}
// mempool.space may aggregate the entire tail into its last entry.
// It isn't one enormous block. Keep it as backlog, never a single bus.
export function bitcoinBuses(blocks, max = 5) {
  const result = []
  for (const b of blocks) {
    if (result.length >= max || b.blockVSize > 1e6 || !b.nTx) break
    if (result.length && b.blockVSize < 990000) break
    result.push({ count: b.nTx, load: b.blockVSize / 1e6, median: b.medianFee })
  }
  return result
}
// A new block can arrive between snapshots. Remove known inclusions from the
// display only. The unmodified provider set remains the base for the next delta.
export function outstanding(pool, blocks) {
  return excludeConfirmed(pool, confirmedIDs(blocks), 0)
}

function senderFloors(blocks) {
  const floors = new Map()
  for (const block of blocks)
    for (const tx of block.rows) {
      if (!tx.from) continue
      const sender = tx.from.toLowerCase()
      floors.set(sender, Math.max(floors.get(sender) ?? 0, (tx.nonce ?? 0) + 1))
    }
  return floors
}

/** @param {{height:number,hash:string,row:{id:string,from?:string,nonce?:number}}[]} [lookups] */
function confirmedIDs(blocks, lookups = []) {
  const included = new Set()
  for (const block of blocks) for (const row of block.rows) included.add(row.id)
  const floors = senderFloors(blocks)
  for (const { row, height, hash } of lookups) {
    const canonical = blocks.find((b) => b.height === height)
    if (canonical && canonical.id !== hash) continue
    included.add(row.id)
    if (row.from) {
      const sender = row.from.toLowerCase()
      floors.set(sender, Math.max(floors.get(sender) ?? 0, (row.nonce ?? 0) + 1))
    }
  }
  return { ids: included, floors }
}

function excludeConfirmed(pool, included, start) {
  const { ids, floors } = included
  // ETH inventory rows and IDs correspond 1:1. A block can arrive before
  // the pool delta, or a stale snapshot can carry a different hash for a
  // nonce that has already been consumed.
  // A UTXO provider can also include a sender on every row. Never apply
  // nonce rules to those rows or invalidate a worker's Bitcoin indices.
  const accountChain = pool.chain
    ? pool.chain === 'eth'
    : pool.rows[0]?.from && !pool.rows[0]?.vsize
  if (accountChain && pool.rows.length === pool.ids.length) {
    let changed = false
    const rows = []
    for (const tx of pool.rows) {
      const floor = floors.get(tx.from?.toLowerCase())
      const next = Math.max(floor ?? 0, tx.accountNonce ?? 0)
      if (ids.has(tx.id) || (tx.nonce ?? 0) < next) {
        changed = true
        continue
      }
      if (floor != null && next !== tx.accountNonce) {
        rows.push({ ...tx, accountNonce: next })
        changed = true
      } else rows.push(tx)
    }
    return changed ? { ...pool, rows, ids: rows.map((tx) => tx.id) } : pool
  }
  if (!ids.size) return pool
  for (let i = start; i < pool.ids.length; i++) {
    if (!ids.has(pool.ids[i])) continue
    return {
      ...pool,
      plan: undefined,
      ids: pool.ids.filter((id) => !ids.has(id)),
      rows: pool.rows.filter((row) => !ids.has(row.id)),
    }
  }
  return pool
}

// Wire deltas preserve the surviving prefix. If the previous inventory
// was clean and the same history still applies, only the tail can overlap.
// Check everything after a new head, reorg, skipped delta or filtered base.
/** @param {{height:number,hash:string,row:{id:string,from?:string,nonce?:number}}[]} [lookups] */
export function reconcilePool(raw, blocks, cached, lookups = undefined) {
  const sameHistory = cached?.blocks === blocks && cached?.lookups === lookups
  if (sameHistory && cached.raw === raw) return cached
  const included = sameHistory ? cached.included : confirmedIDs(blocks, lookups)
  const cleanBase = sameHistory && cached.raw === cached.result && raw.delta?.base === cached.raw.at
  const start = cleanBase ? raw.ids.length - raw.delta.appended : 0
  const result = excludeConfirmed(raw, included, start)
  return { raw, blocks, included, result, lookups }
}

// A delta is tied to the exact unfiltered snapshot. "outside" drops Bitcoin
// projection metadata while preserving the transaction in the searchable pool.
export function applyPool(previous, packet, chain) {
  if (!packet.at || (packet.base && packet.base !== previous?.at)) throw Error('Wrong pool base')
  const known = new Map(packet.base ? previous.rows.map((r) => [r.id, r]) : [])
  for (const id of packet.removed ?? []) known.delete(id)
  for (const id of packet.outside ?? []) known.delete(id)
  for (const row of packet.pending ?? []) known.set(row.id, row)
  const rows = Array.from(known.values()).sort((a, b) => b.fee - a.fee || a.id.localeCompare(b.id))
  let ids
  if (chain !== 'eth') {
    if (rows.length !== (packet.detailed ?? packet.projected ?? 0))
      throw Error('Incomplete transaction details')
    ids = bitcoinIDs(previous, packet, rows)
  } else ids = rows.map((r) => r.id)
  if (ids.length !== packet.total) throw Error('Incomplete inventory')
  return {
    chain,
    headId: packet.headId,
    at: packet.at,
    snapshotAt: packet.snapshotAt ?? packet.at,
    stream: !!packet.stream,
    queued: packet.coverageLimit ? undefined : packet.queued,
    coverageLimit: packet.coverageLimit,
    checking: packet.checking,
    streamOnly: packet.streamOnly,
    detailed: packet.detailed != null,
    blocks: packet.blocks ?? [],
    ids,
    rows,
  }
}
