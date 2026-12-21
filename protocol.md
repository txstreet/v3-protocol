## Relay protocol

**Street Lab HTTP protocol · street-lab/1**

This is the implemented browser–relay contract. A backend can use any language, database or upstream feed. The browser needs HTTP GET and JSON only.

### Mod integrations

The built-in ETH, BTC and LTC profile below remains unchanged. Browser and bundled mods can add [native coins](https://github.com/txstreet/v3-frontend/blob/main/AGENTS.md#native-coins) with `manifest.network` and `hooks.fetchStreet`. The hook adapts a public API or relay into a StreetSnapshot for the native renderer. [Ethereum providers](https://github.com/txstreet/v3-frontend/blob/main/AGENTS.md#networks-and-providers) use a separate pool contract. Ethereum wire IDs are scoped to the local mod id before reducing packets, so equal provider names do not combine inventories. Remote providers use credential-free browser requests. Cross-origin relays must allow the public frontend origin. Extensions can also provide custom transports and service replacements.

### Try an alternative relay

```sh
npm run check:relay -- http://127.0.0.1:8080
TXSTREET_RELAY=http://127.0.0.1:8080 npm run dev
```

In production, proxy the browser's `/relay/*` to the backend root and remove the prefix. Keep credentials, provider URLs and subscription management on the server. Register a source in the relay to add it to the Ethereum picker. To combine independent services, route each component through the same proxy and publish one capabilities document. The UI currently selects one Ethereum pool at a time.

The check reads discovery, each advertised head and each pool twice through the browser reducer. It tests live interoperability at that moment. It cannot establish completeness against a global pool, uptime, or every optional path. Run `npm test` for offline reducer fixtures and `cd relay && go test ./...` for the reference adapters.

### Discovery

`GET /capabilities` returns the following shape. This example advertises a custom Ethereum provider.

```json
{
  "profile": "street-lab/1",
  "networks": ["eth", "btc", "ltc"],
  "modules": ["blocks", "pool", "pool-deltas", "statistics", "registry"],
  "blockSources": {"eth":"My node","btc":"mempool.space","ltc":"Litecoin Space"},
  "poolSources": {"eth":[{"id":"my-node","name":"My node","pollMs":1500}]}
}
```

- Network aliases are Ethereum mainnet (chain ID 1), Bitcoin mainnet and Litecoin mainnet. The reference UI has these three fixed streets. For a partial backend use a proxy for unsupported streets or return an unavailable response. The UI can request optional endpoints independently.
- Source IDs are unique within a chain, 1–40 lowercase letters, digits or hyphens. Names are plain text, 1–50 characters. The browser waits an integer 1000–60000 ms after each successful poll. The first source is the default. A saved preference wins if still available. An empty Ethereum list means blocks only.
- Additional response fields and modules are allowed. Preserve existing field meaning and units. Breaking changes require a new profile. Incompatible discovery disables Ethereum pending and triggers retries. The reference relay's scenario module is for tests only.
- Use JSON, UTF-8, HTTP 200 for success and Cache-Control no-store for changing heads and pools. Return 400 for unknown source IDs and 503 for unavailable or incomplete inventory. A valid empty snapshot has total zero. Never substitute sampled data or silently switch sources.

### Pending component

`GET /pool/eth?source=my-node&since=0` requests a full inventory. The reference relay defaults to the combined TxStreet Pool (wire ID `publicnode`) if source is omitted. Always echo the selected ID in the Ethereum packet. The following synthetic example shows a single pending transaction.

```json
{
  "source":"my-node","at":1800000000000,"snapshotAt":1800000000000,
  "stream":false,"queued":2,"total":1,
  "pending":[{
    "id":"0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "from":"0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "to":"0xcccccccccccccccccccccccccccccccccccccccc",
    "nonce":3,"accountNonce":3,"gas":21000,"amount":"1000000000000000000",
    "fee":1.5,"cap":2.0,"priority":0.2,"size":1,"selector":"empty"
  }]
}
```

- By default the inventory covers all accepted pending candidates observed by that provider, with one current candidate per sender and nonce. Queued transactions are counted separately. Fee eligibility and bus assignments are frontend estimates. Keep underpriced pending rows searchable. Never infer confirmation from removal.
- On ETH, optional `headId` is the hash of the confirmed block against which the provider has reconciled membership. The reference reader requests that head on change, before rendering the associated removals. It still validates block data separately. Include the current hash on snapshots and deltas, including a head change without a membership change. The reference relay serves ETH WebSocket requests at least 400 ms apart and HTTP clients use the advertised poll interval.
- On ETH, optional `accountNonce` is the next nonce supported by confirmed account state. Zero is meaningful. A pending nonce below this value is invalid. On advancement, remove consumed IDs **and** upsert every surviving row for the sender with the updated value. Keep this field consistent across the sender. A gap can leave a row waiting and searchable, but it cannot be projected ahead of its missing predecessor. A confirmed nonce alone cannot tell which competing hash was included.
- Optional limited sources declare `coverageLimit` on every packet. `total` is the number of published candidates within this limit. Do not extrapolate a full network count or interpret queued as measured. `checking` counts candidates awaiting account checks outside that inventory. `streamOnly` means the baseline was unusable and coverage comes from observed arrivals. Pending rows with `rounded:true` carry a rounded estimate in base units. Use an independent lookup for exact amounts.
- The reference source `txcity` is an explicitly limited ETH adapter. Its count is capped at 3,000. The standalone list stays separate. An opt-in processor advertising txcity-early can also merge validated live events with rounded values into the main feed. It uses Socket.IO events over Engine.IO 4, the ETH-transactions room and the v2 pending list. Snapshot age is estimated from the newest transaction timestamp. A stale or absent baseline falls back to live arrivals. A disconnect requires a fresh session.
- Scope cursors to a network and source. `at` is a positive safe integer based on Unix milliseconds, increasing on changes. `snapshotAt` records the baseline in milliseconds. `stream` describes a connected upstream stream. Snapshot providers omit it or send false. `total` counts distinct pending IDs after all edits. Empty lists can be omitted.
- The next poll sends `since=<at>`. Return 304 with no body if unchanged. A fresh full snapshot without base is always valid. Snapshot-only servers need no edit log. If a cursor is unknown, expired or from before a restart, send a fresh full snapshot.
- A delta carries the exact prior cursor in `base`, a greater `at`, and current metadata. Delete `removed` IDs, then upsert `pending` rows. Send both changes for a replacement. This example removes the previous row.

```json
{"source":"my-node","base":1800000000000,"at":1800000001500,"snapshotAt":1800000000000,"stream":true,"queued":2,"total":0,"removed":["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]}
```

- On a source switch, abort the old poll, drop the raw inventory and start at zero. Invalid source, cursor, count or feed loss clears pending until a full refresh. Keep the raw provider inventory separate from the displayed copy that excludes recently mined IDs. An inspector can retain a labeled snapshot for comparison.
- `GET /pool/btc?since=0` and `/pool/ltc?since=0` use the same envelope without a source. Include every pending txid in `ids` on full snapshots. Send additions on deltas and retire IDs with `removed`. A delta's `outside` clears details while retaining membership. A missing row alone does not establish confirmation.
- **Bitcoin** sends `detailed`, the number of IDs with fee and size data after applying all edits. Zero is valid. Include those rows in `pending` on the initial snapshot and only changed rows on a delta. Each row has a unique lowercase 64-digit hex `id`, nonnegative `fee` in sat/vB, positive `vsize` in vB (weight divided by four), `amount` and `size` as below. Include `parents` as an array of pending input txids when known. Omission means dependency data may be unavailable. Keep the row when its predicted position changes.
- TxStreet builds Bitcoin candidates locally and ignores provider block boundaries and row order. Known ancestors compete with the child at the combined fee rate. A pending parent without details defers the child. If a parent is already assigned, recalculate the remaining package fee and keep the child in the same or a later block. Each block reserves 8,000 weight units for overhead. ID-only rows remain searchable. Legacy `projected` can supply the detail count during migration.
- **Litecoin** supplies ordered `blocks` capacity estimates with `nTx`, `blockVSize` in vB and `medianFee` in lit/vB. Counts alone do not establish assignments.

### Blocks and transaction rows

`GET /blocks/{chain}` returns the latest complete block. Support If-None-Match with the quoted block ID as ETag and return 304 for a match. Allow same-height replacements. Consumers can skip heights and must check parent linkage before comparing a forecast.

Live ETH blocks may include `receiptSource` (`puddle`, `publicnode`, or `unavailable`). This describes execution data only. Block membership comes from the canonical RPC block. Never infer execution success from inclusion alone.

For the initial `GET /blocks/eth?gasHistory=1` request, a relay may also return `gasHistory`. Send at most 11 preceding linked blocks, newest first, each with `id`, `parent`, `height` and `rows`. Each row contains the gas limit `gas`, receipt gas `used` and optional `to` and `selector`. Use an empty array if receipts are unavailable. The client uses these fields only for gas estimates. They cannot establish transaction membership. Omit the entire field when unsupported. No extra upstream requests are required.

| Fields | Representation |
| --- | --- |
| id, parent, height, timestamp, producer, rows | Block hash, parent hash, integer height, Unix seconds, miner or pool string, complete array of unique transaction rows in inclusion order, with the coinbase first on BTC and LTC |
| used, limit, baseFee | ETH gas used, gas limit and base fee in gwei. BTC/LTC use weight units and omit baseFee |
| Row id, fee, size, amount | Lowercase hash (64 hex digits plus 0x for ETH), numeric fee rate, visual size 1–5, nonnegative decimal integer string in wei, satoshis or litoshis |
| ETH from, to, nonce, gas | Lowercase sender and recipient, integer nonce (omitted means zero), gas limit. Omit to for contract creation |
| ETH fee, cap, priority, selector | Gas price in gwei, optional maximum and priority rates in gwei, optional 4-byte hex selector or empty string marker `"empty"` |
| ETH used, execution | Optional receipt gas used and Success or Reverted. Omit unknown results |
| BTC/LTC vsize, fee | Virtual bytes and sat/vB or lit/vB. Output sum can include change |
| paid, seen | Optional exact fee as a decimal integer string in base units and first observed Unix seconds |

### Independent components

- Optional `market` module, `GET /market` returns an object keyed by chain. Each entry contains current_price in USD, last_updated (RFC3339) and optional circulating_supply in coins, market_cap and total_volume (24h) in USD. The reference relay requests CoinGecko at most once every two minutes across all streets, omits quotes older than 15 minutes and returns 503 when none are available.
- `GET /stats/{chain}` returns numeric at (Unix ms), pending, queued and rate (gwei or native base units per virtual byte). UTXO estimates may include halfHour, hour and vsize (virtual bytes). Block responses may include bytes and UTXO mining difficulty. The selected pool supplies its own count independently of fee statistics.
- `GET /btc/tx/{id}` and `/ltc/tx/{id}` return txid, fee in base units, weight, status.confirmed, status.block_height, vin and vout. A vin entry has a nullable prevout. Outputs carry value and optional scriptpubkey_address.
- `GET /registry/1` returns version 1, chainId 1, updatedAt in milliseconds and entries keyed by lowercase address with name, category, source and optional house. Labels are annotations and never determine inclusion.
- New features can advertise another module and optional endpoint. Keep block, pool and visual state independent. Unknown data should leave existing explorer features usable.

### Prompt for a backend fork

> Read the relay protocol in AGENTS.md, src/protocol.mjs and tests/protocol.mjs. Implement street-lab/1 for my data source. Advertise its stable ID and display name. Start with complete snapshots, preserve exact amounts and separate pending from queued. Return 503 on partial data. Test a replacement, an unseen inclusion, a source switch and outage recovery. Run npm run check:relay against the new server. Keep existing renderers unchanged and report coverage limits.

### Transaction details and activity

The transactions module supports opening IDs outside the current inventory. `GET /eth/tx/{id}?source=publicnode` returns a single Ethereum row plus source. An included transaction adds height, blockHash and optional one-based position, timestamp (Unix seconds), contract (created address) and receipt fields. The reference relay tries PublicNode if the selected Tatum lookup is unavailable. The returned source identifies the respondent. BTC and LTC use the UTXO detail response above, with status.block_hash and status.block_time when available. Respond with an error if the provider cannot find an ID. A failed lookup does not establish eviction.

Bitcoin rows can supply an optional activity value of inscription, op-return or taproot. This adapter uses [mempool transaction flags](https://github.com/mempool/mempool/blob/master/backend/src/mempool.interfaces.ts) from block summaries and [projected rows](https://github.com/mempool/mempool/blob/master/backend/src/api/mempool-blocks.ts), in that precedence order when flags overlap. Each describes a transaction pattern. None identifies an originating wallet. Leave unclassified rows unassigned.

### Search and history

The search module exposes read-only lookups. Requests never advance the observed head, change a projection or add historical rows to the live feed.

| GET endpoint | Contract |
| --- | --- |
| /search/{chain}/{hash} | Returns chain, canonical id and kind equal to tx, block or unknown. An optional source=tatum selects the first Ethereum lookup. The relay can try its default source. Unknown is inconclusive. |
| /blocks/{chain}/{key} | Key is a canonical decimal height in the uint32 range or a full hash. Returns the complete block shape above. Reject a different height or hash, invalid limits, duplicate transaction IDs and partial rosters. |
| /address/{chain}/{address} | Returns address and native balance as a decimal integer string in wei, satoshis or litoshis. Ethereum may include numeric nonce. BTC and LTC may include confirmed and pending transaction counts and up to 25 recent entries with id, optional transaction fee paid (base unit integer string), and optional confirmed height, blockHash and timestamp (Unix seconds). Omitted history is unknown. |

Ethereum IDs include the 0x prefix. Bitcoin and Litecoin use bare hex. Preserve Base58 case. Address format checks only select candidate networks. The provider must resolve the address. A malformed request returns HTTP 400 and unavailable details return 502. Explicit searches can reach an upstream service. Keep partial text local.

### Registry extensions

A registry entry may include logoURI. Use a restricted HTTPS image host list and a local fallback. Never execute metadata as markup. Discovery of observed-projects enables GET /registry/1/observed?since=0 with the registry envelope. The reference adapter returns up to 512 entries. Pass updatedAt back unchanged as the next since cursor. A 304 means unchanged. Merge updates by address. A lower revision indicates a reset. Prefer curated records over observed labels. Metadata is advisory and changes independently of chain status.

### Explorer extensions to street-lab/1

Every module is additive. A relay may omit unsupported fields. Missing receipts, events or history do not establish that no activity occurred. The browser uses the same display components in the desktop and standalone pages. Share links use /{chain}/{tx|address|block}/{identifier} with the full canonical address or hash. Share links omit workspace state, source choices and observation times.

| Module | Read contract |
| --- | --- |
| head | GET /head/{chain} returns the latest observed block id, height and timestamp in seconds using the same cache as /blocks. An optional address on /head/eth?address=0x… adds blocks (up to 12 contiguous observed heads), recent (id, optional height, from, to, amount in wei, optional selector, and optional confirmed fields execution, blockHash, timestamp in Unix seconds and paid in wei as an integer string), events (id, height, log), truncated and optional pool. Missing height means observed pending. Only an already active PublicNode stream contributes pending rows. A gap or parent mismatch resets the window. Truncation limits matching logs to 100 or 256 KiB of encoded log data. |
| receipts | GET /eth/tx/{hash} may include type, chainId, input, effectiveGasPrice, baseFeePerGas, blobGasPrice, blobGasUsed, blobVersionedHashes, authorizationList (address, nonce, chainId) and logs (address, topics, data, logIndex). These retain RPC hex encoding. Prices are wei per gas unit. The existing paid field covers execution only. Add blob cost separately. Emit logs only when the receipt matches both transaction and block. Empty logs and missing logs have different meanings. |
| receipts | Confirmed ETH rows optionally carry positive counts for transfers (transfer-like logs), operations (user operation logs), blobs (versioned hashes) and authorizations (submitted tuples). Counts can overlap. A batch counts once. Treat log shapes as evidence from the emitter, not proof of identity, successful delegation or issuer legitimacy. Registry decimals are optional integers from 0 to 255. |
| search | GET /address/eth/{address}?code=1 adds optional codeBytes and delegate from the latest code. BTC and LTC responses may include received and spent as decimal integer strings, unspent as a confirmed output count, pendingDelta and per-row delta as signed decimal integer strings in satoshis or litoshis. Omit delta on incomplete input data. |
| outspends | BTC/LTC transaction responses can include version, locktime, size (bytes), vin txid, vout index, sequence, is_coinbase and scriptpubkey_type on outputs. GET /{chain}/outspends/{txid} returns an array aligned to output indices with spent, and txid and vin where available. A status is an observation and can change. |
| utxos | GET /{chain}/utxos/{address} returns the Esplora output array with txid, vout, integer value and status.confirmed plus optional status.block_height. The provider may restrict large addresses. |
| eth-history | GET /history/eth/{address}/{kind}?page=1 supports transactions, internal, tokens and nfts. Pages 1–100 have at most 25 newest-first rows. Fields are strings named hash, blockNumber, timeStamp, from, to, value, contractAddress, tokenSymbol, tokenDecimal, tokenID and isError. Unavailable fields are empty strings. tokenID is an ERC-721 ID. Internal calls and token transfers may share a hash. A changing head can shift page boundaries. |

The reference adapter advertises eth-history only with ETHERSCAN_API_KEY in the relay environment. Requests are restricted to Ethereum mainnet, four account actions and one uncached lookup per second per process. It keeps up to 256 pages for 60 seconds. 404 indicates disabled history, 429 indicates throttling and 502 indicates unavailable or malformed upstream data. A live deployment needs its own quota policy. The optional provider receives queried addresses. Keep provider credentials out of clients, logs and error payloads.

Visible transaction details refresh every 12 seconds pending on ETH, 30 seconds pending elsewhere and 120 seconds once included. Latest height is independent. Address details refresh every 30 or 60 seconds. Recent ETH observations refresh every 12 seconds, indexed pages every 75 seconds and output data every minute. Hidden tabs and minimized inspectors suspend these detail timers. A hash-selected block remains fixed while the street advances.

### Rollup checkpoints

The optional `rollups` module supports `GET /rollup/{chain}/{tag}`. Network IDs are `arb` for Arbitrum One and `base` for Base. Each of `latest`, `safe` and `finalized` returns an independent L2 block with its ordered transaction rows, or HTTP 503 on failure. The reference relay uses the provider's eth_getBlockByNumber tag and caches these independently for 1, 12 and 30 seconds respectively. ETags identify block hashes. Requests with a matching If-None-Match can return 304. No pending inventory or intermediate history is implied.

All heights and timestamps describe L2 blocks. Safe and finalized refer to the node's view of Ethereum settlement. Neither tag supplies an Ethereum inclusion block number or a withdrawal readiness guarantee. Amounts are in wei, gas prices in gwei. Receipt data and L1 fees are omitted. Avoid treating gas limits as actual fees or a universal capacity measure. See [Arbitrum finality](https://docs.arbitrum.io/build-decentralized-apps/troubleshooting-building) and [Base derivation](https://docs.base.org/base-chain/specs/protocol/consensus/derivation).

#### Optional Ethereum pool comparison

The optional `pool-comparison` module exposes `GET /pool/eth/compare` while the PublicNode stream is active. It returns local pending count `local` at `at`, snapshot counts `public` and `tatum` at `publicAt` and `tatumAt`, and intersections with local hashes `publicShared` and `tatumShared`. Timestamps are Unix milliseconds. Missing `tatumAt` means unavailable. Ignore Tatum counts in that case. `conflicts` counts Tatum-only hashes with a competing local sender/nonce. A 503 means the local stream is unavailable. Queued transactions are excluded. Comparisons do not import Tatum rows.

The Ethereum picker offers TxStreet Pool and TxCity. A saved standalone Tatum preference falls back to the first advertised source, TxStreet Pool. The reference relay retains the wire ID `publicnode` for TxStreet Pool. Its shared inventory reconciles PublicNode notifications and available PublicNode and Tatum pending snapshots on startup and about every five and two minutes respectively. Queued counts come from the primary snapshot when available and otherwise the secondary. The relay preserves first observation in `seen` (Unix seconds), prefers higher fee caps then priority caps for competing nonces, and expires unobserved entries on refresh after 15 minutes. This estimate may retain dropped transactions or miss private transactions. While disconnected, the relay refreshes the observed inventory from available snapshots with `stream: false`.

## Direction under discussion

A future **experience** could bundle a street layout, pinned mod versions, preferences, author credits and a preview. Opening its link should show the changes, ask before connecting to new hosts, run in a temporary profile and offer **Keep**, **Remix** or **Leave**. Separate published revisions from drafts so a working link remains reproducible. This proposal does not add fields to API 1. Current links do not load a collection, install code or host multiplayer sessions.

## Processor v3 extensions

Use the same API root as the existing street-lab/1 endpoints. Single-server installs prefix these paths with /relay. See README for installation and recovery. The optional capabilities are additive. Keep custom, TxCity and official histories separate.

- `series` exposes GET /series/{eth|btc|ltc}?range=15m (also 1h, 24h, 7d, 30d, 1y). It returns at most 301 ascending {at, values} samples. The timestamp is Unix milliseconds. Values are numeric by Network.svelte metric ID. Missing metrics are unavailable. The last reading per time bucket is returned. Never fill gaps with zeros.
- `pool-websocket` exposes /stream/eth for the standard pool and /stream/btc. Send the previous packet timestamp as decimal text or 0 for a snapshot. Each request gets one JSON pool packet or null for unchanged. Keep one request in flight. Check base before applying a delta and request 0 after mismatch. Resume via the HTTP pool endpoint on failure. Litecoin and third-party sources retain HTTP.
- GET /processor/health returns recorder freshness and per-chain observation time, head and pool availability. HTTP 503 indicates missing or stale recorder samples. Check the flags separately for upstream outages.
- Keep raw arrivals separate from validated transactions. Test restarts and unavailable providers. Never restore a pending list as authoritative or label absence as confirmation. Run go test -race ./... inside relay, then npm test and npm run build from street-lab.
