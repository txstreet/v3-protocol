// Calibrate against recent receipts on the current branch. No per-transaction
// RPC, simulation, sender balances or access to the private order flow needed.
import { linkedBlocks } from './recentBlocks.mjs'

const minimum = 21000
const bands = (gas) => Math.floor(Math.log2(gas / minimum) * 2)
const clampGas = (n, limit) => Math.max(minimum, Math.min(limit, Math.round(n)))

function keys(row) {
  const selector = typeof row.selector === 'string' ? row.selector.toLowerCase() : ''
  const address = typeof row.to === 'string' ? row.to.toLowerCase() : ''
  const kind = !address ? 'creation' : selector === 'empty' ? 'empty' : 'call'
  const band = bands(row.gas)
  const list = []
  if (address && selector) {
    const signature = address + '/' + selector
    list.push(['exact/' + signature + '/' + row.gas, 'same contract, method and limit', 2])
    list.push(['similar/' + signature + '/' + band, 'same contract and method, similar limits', 3])
    if (selector !== 'empty') list.push(['contract/' + signature, 'same contract and method', 4])
    list.push(['method/' + selector + '/' + band, 'same method, similar limits', 5])
  }
  list.push([kind + '/' + band, 'similar calls and limits', 6])
  // Sparse bands (especially very large limits) borrow the two adjacent
  // half-octaves. This avoids multiplying a 15M cap by the network average.
  list.push(['near/' + kind + '/' + band, 'nearby gas limits', 5])
  return list
}

export function gasModel(history) {
  const groups = new Map()
  let count = 0,
    requested = 0,
    consumed = 0
  // A warm relay may include lightweight prior receipt rows on the first
  // head. They are evidence for gas estimates only, never block membership.
  const live = linkedBlocks(history, new Map(), 12)
  const prior = live.at(-1)?.gasHistory
  const samples = Array.isArray(prior)
    ? linkedBlocks(
        live.concat(prior.slice(0, 11).filter((b) => b?.id && Array.isArray(b.rows))),
        new Map(),
        12,
      )
    : live
  for (const block of samples) {
    for (const row of block.rows) {
      if (
        !Number.isSafeInteger(row?.used) ||
        !Number.isSafeInteger(row.gas) ||
        row.used < minimum ||
        row.used > row.gas
      )
        continue
      count++
      requested += row.gas
      consumed += row.used
      if (row.gas === minimum) continue
      for (const [key] of keys(row)) {
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(row.used)
        if (key.startsWith('near/')) {
          const split = key.lastIndexOf('/') + 1
          for (const shift of [-1, 1]) {
            const other = key.slice(0, split) + (Number(key.slice(split)) + shift)
            if (!groups.has(other)) groups.set(other, [])
            groups.get(other).push(row.used)
          }
        }
      }
    }
  }
  // Trim outliers on both sides for repeated calls, keeping a mean for
  // mixed workloads. The estimate represents typical consumption per call.
  const stats = new Map()
  function estimate(row) {
    const limit = row.gas
    if (limit === minimum)
      return { estimatedGas: minimum, gasBasis: '21,000 gas limit', gasSamples: 0 }
    for (const [key, basis, threshold] of keys(row)) {
      const bucket = groups.get(key)
      if (!bucket || bucket.length < threshold) continue
      if (!stats.has(key)) {
        bucket.sort((a, b) => a - b)
        const trim = Math.floor(bucket.length / 10)
        const values = bucket.slice(trim, bucket.length - trim)
        stats.set(key, values.reduce((sum, n) => sum + n, 0) / values.length)
      }
      return {
        estimatedGas: clampGas(stats.get(key), limit),
        gasBasis: basis,
        gasSamples: bucket.length,
      }
    }
    return {
      estimatedGas: clampGas(requested ? limit * (consumed / requested) : limit, limit),
      gasBasis: count ? 'recent gas usage ratio' : 'gas limit only',
      gasSamples: count,
    }
  }
  return estimate
}

// Reuse the model until the linked history changes. Never write estimates
// to a relay row, a delta base, or a previously opened forecast.
export function gasForecaster() {
  let previous, history, estimate, result
  return (pool, blocks, base) => {
    if (!blocks.length) return pool
    if (previous === pool && history === blocks && result.nextBaseFee === base) return result
    if (history !== blocks) {
      estimate = gasModel(blocks)
      history = blocks
    }
    const rows = pool.rows.map((row) => ({ ...row, ...estimate(row), waitReason: undefined }))
    const senders = new Map()
    for (const row of rows) {
      const key = row.from?.toLowerCase() || row.id
      if (!senders.has(key)) senders.set(key, [])
      senders.get(key).push(row)
    }
    const waiting = { fee: 0, nonce: 0, limit: 0 }
    for (const group of senders.values()) {
      group.sort((a, b) => (a.nonce ?? 0) - (b.nonce ?? 0))
      let next = group[0].accountNonce ?? group[0].nonce ?? 0
      for (const row of group) {
        const reason =
          (row.cap ?? row.fee) < base
            ? 'fee'
            : (row.nonce ?? 0) !== next
              ? 'nonce'
              : row.gas > blocks[0].limit
                ? 'limit'
                : undefined
        if (reason) {
          row.waitReason = reason
          waiting[reason]++
        } else next++
      }
    }
    previous = pool
    result = { ...pool, rows, waiting, nextBaseFee: base }
    return result
  }
}

export function waitingLabel(row) {
  if (row?.waitReason === 'fee') return 'Below next base fee'
  if (row?.waitReason === 'nonce') return 'Waiting for earlier nonce'
  if (row?.waitReason === 'limit') return 'Exceeds block gas limit'
  return 'Outside forecast'
}
