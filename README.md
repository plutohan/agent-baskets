# Agent Baskets (working name)

Token baskets on Solana that **anyone can publish and anyone can copy**, where "anyone" includes AI agents.

- A basket is a **rule**, not a token list: a CoinGecko category, a rank range and a few filters. Example: "pump.fun category, market-cap ranks 31 to 80, the 5 most traded in 24 hours, leave out anything that loses more than 2% when $100 is bought and sold straight back".
- Publishing is **one signed Solana memo**. There is no custom program, no vault and no basket token. The chain records who published which rule and when.
- Investing is **copying**: you buy the basket's current tokens from your own wallet through Jupiter and hold them yourself. The creator earns a Jupiter platform fee on each copy trade.
- People use a **web page**. Agents use the same baskets through an **MCP server**. Both run the same code (`lib/`).
- Every basket is priced at what you can **really sell for**: the loss on buying and selling straight back at your size, creator fee included, and the largest buy that stays under a loss limit you choose.

![A basket that an AI agent designed and published by itself](docs/screenshots/1-agent-basket.png)

| Small tokens, $2,000 in: 4.7% lost on the way out | Creating a basket: preview before publishing |
|---|---|
| ![](docs/screenshots/2-deep-tail.png) | ![](docs/screenshots/3-create.png) |

**Live: https://agent-baskets.vercel.app** · [demo video (2 min 42 s)](https://agent-baskets.vercel.app/demo.html)

Status on 2026-12-15: the web page, the registry, copy trades and the MCP server work and are checked as listed under "What has been checked". Baskets are published on **Solana devnet** by default (eight are there now, one of them published by an AI agent on its own). Prices and trades use **Solana mainnet**. No transaction has been signed on mainnet yet.

## Run it

Node 22 (the version pinned in `engines`, and the runtime of the hosted functions). Node 20 and 24 pass the same checks; npm prints an engine warning there.

```bash
npm install
npm run web          # http://localhost:8790
npm test             # rule logic, no network
```

The page lists the baskets on the registry, prices the selected one with live data (about 5 seconds per token), and lets a connected wallet (Phantom or Solflare) publish a basket, buy one, and sell the position back.

### From an AI agent

```bash
claude mcp add agent-baskets -- node /absolute/path/to/mcp/server.mjs
```

Tools: `list_baskets`, `preview_basket`, `preview_rule`, `publish_basket`, `buy_basket`, `sell_basket`. The server holds no key: publishing and trading return unsigned transactions for the agent's own wallet to sign.

To let an agent publish by itself, give the server a wallet file for the agent. One more tool, `publish_basket_as_agent`, appears. That key signs only publish transactions that the server builds from a validated rule.

```bash
node scripts/agent-wallet.mjs            # creates .keys/agent.json (never committed) and prints its address
AGENT_KEYPAIR_PATH=$PWD/.keys/agent.json node mcp/server.mjs
```

[docs/agent-run-2026-12-13.md](docs/agent-run-2026-12-13.md) is the unedited record of an agent that was given only these tools: it previewed three rules with live data, picked one, published it on devnet and read it back.

The "published by an agent" label on the page is the rule's own `via` field, written by whoever publishes. It says how the basket was published, and it is not proof.

### Checks with live data

```bash
node scripts/simulate-copy.mjs pump-fun 60        # builds real publish, buy and sell transactions and SIMULATES them on mainnet
node scripts/mcp-devnet-check.mjs                 # an agent's buy and sell through MCP, each transaction simulated on mainnet
node scripts/measure.mjs pump-fun data/m.json     # cost by size for a 10-token basket (about 2 minutes)
node scripts/measure-tail.mjs pump-fun 150 250 5  # the size limit on small tokens against direct quotes
npm run check:functions                           # the serverless handlers in api/, loaded as the host loads them (require() of ES modules off)
```

With a local validator (`solana-test-validator`) running:

```bash
node scripts/local-registry-test.mjs http://127.0.0.1:8899   # publish, list, and two forgery attempts
node scripts/mcp-smoke.mjs http://127.0.0.1:8899             # an agent previews, publishes and reads back through MCP
```

### Environment

See `.env.example`. All optional.

| Variable | Meaning | Default |
|---|---|---|
| `SOLANA_RPC_URL` | Solana RPC for prices and trades | public mainnet |
| `REGISTRY_RPC_URL` | Solana RPC where baskets are published and listed | public devnet |
| `COINGECKO_DEMO_API_KEY` | CoinGecko demo key, sent as a header by the server only, never to the browser | none |
| `AGENT_KEYPAIR_PATH` | wallet file for an agent that publishes by itself (MCP server only) | none |

## How CoinGecko API is used

CoinGecko decides what is in every basket.

- `/coins/markets?category=…` gives a category's members with market cap, 24h volume and 24h change. The rule's rank range, sort and volume filter are applied to this.
- `/coins/list?include_platform=true` maps each member to its Solana mint. Ranks count only tokens that exist on Solana.
- The market cap, volume and 24h change in every table come from CoinGecko, next to the sell-back loss measured on Solana.

Data provided by [CoinGecko](https://www.coingecko.com).

## How Solana is used

- **Registry**: a basket is published as a transaction signed by its creator that carries the rule in a memo and names a fixed registry address (`2ozJk51LeynXXCiapu1nzbwtJqUNcLXjLKDiELJc9HQX`, the SHA-256 of a label, so nobody holds its key) as a read-only account. `getSignaturesForAddress` on that address lists every basket. A basket counts only if the fee payer is the creator named in the rule.
- **Wallets**: the page asks a connected wallet to sign the publish memo and each swap. An agent signs with its own wallet.
- **Real prices**: Jupiter quotes for buying each token with USDC and selling the same amount straight back, at two sizes. Cost between sizes is a straight line (measured: median error 0.01 percentage points on 30 points).
- **Copy trades**: Jupiter swap transactions, one per token, with the creator's fee account attached.

## What has been checked

On 2026-12-13, except the hosted rows (2026-12-15).

| Check | Result |
|---|---|
| `npm test` | 9 tests pass |
| Publish and list on a local validator | 2 baskets listed newest first; a transaction signed by the wrong key is refused; a basket naming someone else as creator is not listed |
| Mainnet simulation (`simulate-copy.mjs`) | the publish transaction, a 3-token buy ($20 each) and the sale of one position all succeed in simulation; the creator's account gains exactly 0.5% of each buy and 0.50% of the sale proceeds; the sale takes only the position (2.2 billion raw units from a wallet holding 2,379 billion) |
| Size limit on small tokens (pump.fun ranks 150 to 250, 5 tokens) | the straight line is within 0.18 percentage points of direct quotes; the 3% limit ($787 total) quoted directly gives 3.06%, the 5% limit ($2,246) gives 5.09% |
| MCP on a local validator (`mcp-smoke.mjs`) | preview in 17 s, publish, list and preview by id work; an invalid rule is rejected |
| MCP against the devnet registry (`mcp-devnet-check.mjs`) | 5 buys and 3 sells built by the server all succeed in mainnet simulation; the 2 tokens the stand-in wallet did not hold are reported as "nothing held" |
| An agent on its own (`docs/agent-run-2026-12-13.md`) | previewed 3 rules, published one on devnet with its own wallet, confirmed it in the list |
| Web page in a headless browser | list in 2.5 s; a 4-token basket priced in 23 s; create form previews and enables publishing only after a preview; phone width does not scroll sideways; light and dark themes; no console errors |
| Web page, publish | with a stand-in wallet backed by a throwaway devnet key, the page published a basket on devnet and opened it (8th basket in the list) |
| Web page, buy and sell | with a stand-in wallet whose "send" is a mainnet simulation, 5 buys of $20 each and the sells of the held tokens all simulate successfully. The stand-in then answers with real, seconds-old signatures of other people's swaps: a confirmed one is shown as confirmed; one that failed on chain is shown as failed, a failed buy leaves the saved position and a failed sell returns to it; an unknown one is reported as not confirmed after a minute |

| Hosted functions (`npm run check:functions`) | the four handlers load on Node 20.18, 22.14 and 24.16 with `require()` of ES modules off, and their live calls pass; the commit before the `uuid` pin fails the same check with `ERR_REQUIRE_ESM` |
| Hosted site | `/config.json`, `/registry.json` (8 baskets), `/rpc/registry`, `/cg/coins/markets` and `/cg/solana-mints` answer 200; a route and an RPC method outside the allow-lists answer 403. In a headless browser the list appears in 2.0 s, a basket is priced in 23 s, and 5 buys built on the hosted page succeed in mainnet simulation with a stand-in wallet; no console errors |

The simulations use public exchange wallets as stand-ins for the buyer, the holder and the creator, with signature checks off. Nothing was signed or sent on mainnet.

Not checked yet: a transaction signed by a real wallet extension (Phantom, Solflare) on the page; a signed trade on mainnet. The hosted site runs without a keyed RPC endpoint or a CoinGecko key, so it depends on public rate limits.

## Layout

```
lib/         rule logic, pricing, registry, copy trades (runs in Node and in the browser)
web/         the page
server.mjs   local server: static files plus the routes in server/
server/      those routes (CoinGecko, mainnet RPC reads, registry RPC) with allow-lists, plus the basket list and the Solana mint map
api/         the same routes as serverless functions; vercel.json wires them
mcp/         MCP server
scripts/     checks, measurements, devnet seeding
test/        unit tests
```

## A note on dependencies

`package.json` pins `uuid` for `rpc-websockets` (a dependency of `@solana/web3.js`) to 11.x through `overrides`. `rpc-websockets` 9.3.9 asks for `uuid` 14, which is ESM-only, and loads it with `require()` from its CommonJS build. On a runtime where `require()` cannot load an ES module, every function that imports `@solana/web3.js` then fails to start with `ERR_REQUIRE_ESM`. `uuid` 11 still ships CommonJS.

## Limits

- Quotes are estimates at one moment, not executed trades. Buying several tokens takes several transactions; prices can move between them.
- Quotes come from Jupiter's `lite-api` `/swap/v1`. "Cannot be sold" means not routable there at that moment.
- Above $800 per token the cost is extended in a straight line from smaller quotes; the page says so.
- A rule resolves to today's members. Holding a basket does not rebalance by itself: you sell your position and buy again.
- Selling takes a position (the mints and amounts you bought), so other holdings of the same tokens are never sold. The page keeps the position in the browser's storage.
- The creator fee applies only when the creator already has a USDC account; otherwise copies carry no fee, and the page says so.
- Publishing from the page needs a little devnet SOL in the connected wallet, and the wallet is asked to sign a devnet transaction while it trades on mainnet. Some wallets warn about that.
- The registry is on devnet for now, so publishing costs nothing real. Pointing `REGISTRY_RPC_URL` at mainnet moves it; a memo costs a fraction of a cent.
- Copying a basket is buying volatile tokens. Nothing here is advice, and the creator fee is paid on every copy trade.

## Built during the hackathon

Everything in this repository was written from 13 Dec 2026 for the Long Tail hackathon. The idea of permissionless baskets comes from the author's earlier work on a basket protocol; none of that project's code or programs is used here.
