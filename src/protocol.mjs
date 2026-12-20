import { applyPool } from './projections.mjs'

export function discover(data) {
  if (data?.profile !== 'street-lab/1') throw Error('Unsupported relay profile')
  const sources = data.poolSources?.eth ?? []
  const ids = new Set()
  if (!Array.isArray(sources)) throw Error('Invalid Ethereum sources')
  for (const source of sources) {
    if (
      typeof source?.id !== 'string' ||
      !/^[a-z0-9-]{1,40}$/.test(source.id) ||
      ids.has(source.id) ||
      typeof source.name !== 'string' ||
      !source.name.trim() ||
      source.name.length > 50 ||
      !Number.isInteger(source.pollMs) ||
      source.pollMs < 1000 ||
      source.pollMs > 60000
    )
      throw Error('Invalid Ethereum source')
    ids.add(source.id)
  }
  return sources
}

export function receivePool(previous, packet, chain, source) {
  if (source && (packet.source !== source.id || (previous && previous.source !== source.id)))
    throw Error('Wrong pool source')
  if (
    !Number.isSafeInteger(packet.at) ||
    packet.at <= 0 ||
    (packet.base && packet.at <= packet.base)
  )
    throw Error('Invalid cursor')
  if (chain === 'btc' && packet.detailed != null) {
    if (
      !Number.isSafeInteger(packet.detailed) ||
      packet.detailed < 0 ||
      packet.detailed > packet.total
    )
      throw Error('Invalid Bitcoin detail count')
    const validID = (id) => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id)
    const edited = new Set()
    for (const row of packet.pending ?? []) {
      if (
        !validID(row.id) ||
        edited.has(row.id) ||
        !Number.isFinite(row.fee) ||
        row.fee < 0 ||
        !Number.isFinite(row.vsize) ||
        row.vsize <= 0 ||
        row.vsize > 1e6 ||
        row.height != null ||
        row.blockHash != null ||
        (row.parents != null && (!Array.isArray(row.parents) || !row.parents.every(validID)))
      )
        throw Error('Invalid Bitcoin row')
      edited.add(row.id)
    }
  }
  if (chain === 'eth') {
    if (
      packet.coverageLimit != null &&
      (!Number.isSafeInteger(packet.coverageLimit) ||
        packet.coverageLimit < packet.total ||
        packet.coverageLimit < 1)
    )
      throw Error('Invalid coverage limit')
    if (packet.checking != null && (!Number.isSafeInteger(packet.checking) || packet.checking < 0))
      throw Error('Invalid check count')
    const edited = new Set()
    for (const tx of packet.pending ?? []) {
      if (
        !/^0x[0-9a-f]{64}$/.test(tx.id) ||
        edited.has(tx.id) ||
        !Number.isFinite(tx.fee) ||
        tx.fee < 0 ||
        !Number.isSafeInteger(tx.gas) ||
        tx.gas <= 0 ||
        !Number.isSafeInteger(tx.nonce ?? 0) ||
        (tx.nonce ?? 0) < 0 ||
        (tx.accountNonce !== undefined &&
          (!Number.isSafeInteger(tx.accountNonce) || tx.accountNonce < 0)) ||
        tx.blockHash != null ||
        tx.blockNumber != null ||
        tx.height != null ||
        typeof tx.from !== 'string' ||
        !tx.from ||
        !Number.isFinite(tx.size) ||
        typeof tx.amount !== 'string' ||
        !/^\d+$/.test(tx.amount)
      )
        throw Error('Invalid Ethereum row')
      edited.add(tx.id)
    }
  }
  const pool = applyPool(previous, packet, chain)
  if (chain === 'eth') {
    const senders = new Map()
    for (const row of pool.rows) {
      const sender = row.from.toLowerCase()
      let group = senders.get(sender)
      if (!group) {
        group = { next: row.accountNonce, nonces: new Set() }
        senders.set(sender, group)
      }
      if (group.next !== row.accountNonce || group.nonces.has(row.nonce ?? 0))
        throw Error('Conflicting sender inventory')
      group.nonces.add(row.nonce ?? 0)
    }
  }
  return { ...pool, source: source?.id, sourceName: source?.name }
}
