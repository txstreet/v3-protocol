import test from 'node:test'
import assert from 'node:assert/strict'
import { discover, receivePool } from '../src/protocol.mjs'
import { windowId } from '../src/navigation.mjs'
const local = { id: 'my-node', name: 'Local', pollMs: 1000 }
const info = { profile: 'street-lab/1', poolSources: { eth: [local] } }
const tx = {
  id: '0x' + 'a'.repeat(64),
  from: '0x' + 'b'.repeat(40),
  gas: 21000,
  amount: '1',
  size: 1,
  fee: 1,
}
const packet = { source: local.id, at: 10, total: 1, queued: 0, pending: [tx] }
test('relay advertises new source names without client registration', () => {
  assert.deepEqual(discover(info), [local])
  assert.throws(() => discover({ ...info, profile: 'street-lab/2' }))
  for (const other of [
    local,
    { ...local, id: 'https://other' },
    { ...local, id: 'other', pollMs: 0 },
  ]) {
    assert.throws(() => discover({ ...info, poolSources: { eth: [local, other] } }))
  }
})
test('pending cursors and snapshot windows are isolated per source', () => {
  const original = receivePool(null, packet, 'eth', local)
  const edit = { source: local.id, base: 10, at: 11, removed: [tx.id], total: 0 }
  assert.equal(receivePool(original, edit, 'eth', local).ids.length, 0)
  const other = { ...local, id: 'other' }
  assert.throws(() => receivePool(null, packet, 'eth', other))
  assert.throws(() => receivePool(original, { ...edit, source: other.id }, 'eth', other))
  assert.throws(() => receivePool(original, { ...edit, at: 10 }, 'eth', local))
  const key = (pool) => windowId('eth', { id: 'head' }, '', pool)
  assert.notEqual(key(original), key({ ...original, source: other.id }))
})
test('partial or malformed ETH data never becomes a usable inventory', () => {
  for (const bad of [
    { total: 2 },
    { pending: [tx, tx] },
    { pending: [{ ...tx, amount: '1.5' }] },
    { pending: [{ ...tx, gas: 0 }] },
  ]) {
    assert.throws(() => receivePool(null, { ...packet, ...bad }, 'eth', local))
  }
})

test('reject conflicting ETH edits and mined rows but accept an atomic replacement', () => {
  const original = receivePool(null, packet, 'eth', local)
  const newer = { ...tx, id: '0x' + 'c'.repeat(64) }
  const edit = { source: local.id, at: 11, base: 10, total: 2, pending: [newer] }
  assert.throws(() => receivePool(original, edit, 'eth', local))
  assert.deepEqual(
    receivePool(original, { ...edit, total: 1, removed: [tx.id] }, 'eth', local).ids,
    [newer.id],
  )
  for (const field of [
    { accountNonce: -1 },
    { accountNonce: 1.5 },
    { blockHash: 'confirmed' },
    { height: 10 },
  ])
    assert.throws(() =>
      receivePool(null, { ...packet, pending: [{ ...tx, ...field }] }, 'eth', local),
    )
})
test('limited sources preserve coverage, verification progress and rounded value metadata', () => {
  const p = receivePool(
    null,
    { ...packet, coverageLimit: 3000, checking: 115, pending: [{ ...tx, rounded: true }] },
    'eth',
    local,
  )
  assert.equal(p.coverageLimit, 3000)
  assert.equal(p.checking, 115)
  assert.equal(p.rows[0].rounded, true)
  assert.equal(p.queued, undefined)
})
