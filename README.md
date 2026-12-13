# Agent Baskets (working name)

Token baskets on Solana that **anyone can create and anyone can copy**, where "anyone" includes AI agents.

- A basket is a **rule**, not a token list: a CoinGecko category, a rank range and a few filters. Example: "pump.fun category, market-cap ranks 20 to 60, the 5 with the most 24h volume, leave out anything that costs more than 3% to buy and sell back".
- Publishing is **one signed Solana memo**. There is no custom program, no vault and no basket token. The chain records who published which rule and when.
- Investing is **copying**: you buy the basket's current tokens from your own wallet through Jupiter and hold them yourself. The creator earns a Jupiter platform fee on each copy trade.
- Agents use the same baskets through an **MCP server**. It never holds a key: publishing and trading return unsigned transactions for the agent's own wallet.
- Every basket is priced at what you can **really sell for**: the loss on buying and selling straight back at your size, creator fee included, and the largest size that stays under a loss limit.

Status: 2026-12-13, engine, registry, copy transactions and MCP server work and are tested as listed below. There is no web app yet and nothing has been published on mainnet yet.

## Run it

Node 20 or newer.

```bash
npm install
npm test                                   # rule logic, no network
node scripts/measure.mjs pump-fun data/m.json   # live: cost by size for a 10-token basket (about 2 minutes)
node scripts/simulate-copy.mjs pump-fun 60      # live: builds real publish, buy and sell transactions and SIMULATES them on mainnet; nothing is signed or sent
node scripts/measure-tail.mjs pump-fun 150 250 5 # live: checks the size limit on small tokens against direct quotes
```

With a local validator (`solana-test-validator`) running:

```bash
node scripts/local-registry-test.mjs http://127.0.0.1:8899   # publish, list, and two forgery attempts
node scripts/mcp-smoke.mjs http://127.0.0.1:8899             # an agent previews, publishes and reads back through MCP
```

Use it from an MCP client (Claude Code shown):

```bash
claude mcp add agent-baskets -- node /absolute/path/to/mcp/server.mjs
```

Tools: `list_baskets`, `preview_basket`, `preview_rule`, `publish_basket`, `buy_basket`, `sell_basket`.

Environment (see `.env.example`): `SOLANA_RPC_URL` (trading, default: public mainnet), `REGISTRY_RPC_URL` (where baskets are published and listed, default: same as trading), `COINGECKO_DEMO_API_KEY` (optional; sent as a header, never logged).

## How CoinGecko API is used

CoinGecko decides what is in every basket.

- `/coins/markets?category=…` gives a category's members with market cap, 24h volume and 24h change. The rule's rank range, sort and volume filter are applied to this.
- `/coins/list?include_platform=true` maps each member to its Solana mint. Ranks count only tokens that exist on Solana.
- CoinGecko's price is the chart value that the real sell value is compared with.

Data provided by [CoinGecko](https://www.coingecko.com).

## How Solana is used

- **Registry**: a basket is published as a transaction signed by its creator that carries the rule in a memo and names a fixed registry address as a read-only account. `getSignaturesForAddress` on that address lists every basket. A basket counts only if the fee payer is the creator named in the rule.
- **Real prices**: Jupiter quotes for buying each token with USDC and selling the same amount straight back, at two sizes. Cost between sizes is a straight line (measured: median error 0.01 percentage points on 30 points).
- **Copy trades**: unsigned Jupiter swap transactions, one per token, with the creator's fee account attached.

## What has been checked

| Check | Result |
|---|---|
| `npm test` | 7 tests pass |
| Publish and list on a local validator | 2 baskets listed newest first; a transaction signed by the wrong key is refused; a basket naming someone else as creator is not listed |
| Mainnet simulation (`simulate-copy.mjs`) | the publish transaction, a 3-token buy ($20 each) and the sale of one position all succeed in simulation; the creator's account gains exactly 0.5% of each buy and 0.50% of the sale proceeds; the sale takes only the position (2.2 billion raw units from a wallet holding 2,379 billion) |
| Size limit on small tokens (pump.fun ranks 150 to 250, 5 tokens) | the straight line is within 0.18 percentage points of direct quotes; the 3% limit ($787 total) quoted directly gives 3.06%, the 5% limit ($2,246) gives 5.09% |
| MCP end to end (local validator for the registry, live CoinGecko and Jupiter) | preview in 16 s, publish, list and preview by id work; an invalid rule is rejected |

The simulations use public exchange wallets as stand-ins for the buyer, the holder and the creator, with signature checks off. Nothing was signed or sent.

Not checked yet: a signed transaction on mainnet, categories other than `pump-fun`, a creator without a USDC account on the buy path.

## Limits

- Quotes are estimates at one moment, not executed trades. Buying several tokens takes several transactions; prices can move between them.
- Quotes come from Jupiter's `lite-api` `/swap/v1`. "Cannot be sold" means not routable there at that moment.
- A rule resolves to today's members. Holding a basket does not rebalance by itself: you sell your position and buy again.
- Selling takes a position (the mints and amounts you bought), so other holdings of the same tokens are never sold.
- Copying a basket is buying volatile tokens. Nothing here is advice, and the creator fee is paid on every copy trade.
- The creator fee applies only when the creator already has a USDC account; otherwise copies carry no fee.

## Built during the hackathon

Everything in this repository was written from 13 Dec 2026 for the Long Tail hackathon. The idea of permissionless baskets comes from the author's earlier work on a basket protocol; none of that project's code or programs is used here.
