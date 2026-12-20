// The forecast is separate from the wire inventory. A scoring mod can
// change who gets a seat without changing a fee, hash or nonce on the feed.
export function score(policy, row, normal, base) {
  if (!policy?.rank) return normal
  try {
    const value = policy.rank(row, policy.chain, normal, base, policy.prefs)
    if (Number.isFinite(value) && value >= 0) return value
  } catch {
    /* an unsupported row keeps its original bid */
  }
  return normal
}
// Keep another chain's forecasts intact when one head or pool changes.
export function policyCache() {
  const cache = new WeakMap()
  return (pool, chain, blocks, ranking, estimator) => {
    if (!pool || (!ranking && !estimator)) return pool
    const old = cache.get(pool)
    if (
      old &&
      old.chain === chain &&
      old.ranking === ranking &&
      old.estimator === estimator &&
      (chain !== 'eth' || old.blocks === blocks)
    )
      return old.value
    const value = applyPolicy(pool, chain, blocks, ranking, estimator)
    cache.set(pool, { value, chain, blocks, ranking, estimator })
    return value
  }
}
export function applyPolicy(pool, chain, blocks, ranking, estimator) {
  if (!pool || (!ranking && (!estimator || chain !== 'eth'))) return pool
  let rows = pool.rows
  if (chain === 'eth' && estimator)
    rows = rows.map((row) => {
      try {
        const gas = estimator.hooks.estimateGas(row, blocks, estimator.prefs)
        if (!Number.isFinite(gas) || gas === row.estimatedGas || gas < 21000 || gas > row.gas)
          return row
        return {
          ...row,
          estimatedGas: Math.round(gas),
          gasBasis: estimator.manifest.name + ' · Mod',
          gasSamples: 0,
        }
      } catch {
        return row
      }
    })
  const policy = ranking
    ? { chain, rank: ranking.hooks.rank, prefs: ranking.prefs, name: ranking.manifest.name }
    : undefined
  return { ...pool, rows, policy, plan: chain === 'btc' && policy ? undefined : pool.plan }
}
