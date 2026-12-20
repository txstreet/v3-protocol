// Exercise the exact same discovery and pool reducer as the browser.
import assert from 'node:assert/strict'
import { discover, receivePool } from './src/protocol.mjs'
import { bitcoinForecast } from './src/bitcoinPacking.mjs'

const root = (process.argv[2] || 'http://127.0.0.1:5183').replace(/\/$/, '')
async function get(path, cached = false) {
  const response = await fetch(root + path, { signal: AbortSignal.timeout(30000) })
  if (cached && response.status === 304) return null
  assert.equal(response.status, 200, path + ' returned ' + response.status)
  return response.json()
}
const info = await get('/capabilities')
const sources = discover(info)
for (const chain of info.networks) {
  const spent = new Map()
  try {
    const b = await get('/blocks/' + chain)
    assert.ok(b.id && b.limit > 0 && Number.isInteger(b.height) && Array.isArray(b.rows))
    assert.equal(new Set(b.rows.map((t) => t.id)).size, b.rows.length)
    if (chain === 'eth')
      for (const row of b.rows) {
        const sender = row.from?.toLowerCase()
        if (sender) spent.set(sender, Math.max(spent.get(sender) ?? 0, (row.nonce ?? 0) + 1))
      }
    console.log(chain, 'head', b.height, b.rows.length, 'transactions')
  } catch (e) {
    console.error(chain, e.message)
    process.exitCode = 1
  }
  if (!info.modules.includes('pool')) continue
  for (const source of chain === 'eth' ? sources : [undefined]) {
    try {
      const url = '/pool/' + chain + '?' + (source ? 'source=' + source.id + '&' : '') + 'since='
      const first = receivePool(null, await get(url + 0), chain, source)
      const update = await get(url + first.at, true)
      const result = update ? receivePool(first, update, chain, source) : first
      if (chain === 'btc' && result.detailed) {
        const buses = bitcoinForecast(result)
        const ids = buses.flatMap((b) => b.ids)
        assert.equal(new Set(ids).size, ids.length, 'Duplicate Bitcoin assignment')
        assert.ok(buses.every((b) => b.count > 0 && b.load > 0 && b.load <= 0.998))
        console.log(
          'btc',
          result.rows.length,
          'priced, local blocks',
          buses.map((b) => b.count),
        )
      }
      if (chain === 'eth')
        for (const tx of result.rows) {
          const floor = Math.max(tx.accountNonce ?? 0, spent.get(tx.from.toLowerCase()) ?? 0)
          assert.ok((tx.nonce ?? 0) >= floor, tx.id + ' already used a confirmed nonce')
        }
      console.log(
        chain,
        source?.name ?? '',
        result.ids.length,
        'pending',
        update ? (update.base ? 'delta' : 'snapshot') : 'unchanged',
      )
    } catch (e) {
      console.error(chain, source?.name ?? '', e.message)
      process.exitCode = 1
    }
  }
}
