# Omni-Chain Intent Agent

`Omni-Chain Intent Agent` is a local MCP server that turns a user goal like:

`把我的 1 BTC 换成最划算的 SOL 并转到 Phantom 钱包`

into a previewable execution plan built on:

- `okx-trade-mcp` for OKX market / spot / account operations
- native OKX `Asset` + `Convert` REST APIs for quote, withdrawal, and tracking

The server exposes three high-level tools:

- `intent_plan`
- `intent_execute`
- `intent_status`

## What v1 implements

- Natural-language intent parsing for amount, source asset, target asset, chain, wallet hint, and destination address
- Route comparison between `ATK_SPOT` and `OKX_CONVERT`
- Automatic `funding -> trading` and `trading -> funding` transfers when needed
- EVM + Solana address validation
- Chain compatibility filtering for `Base / Arbitrum / Optimism / Ethereum / Solana`
- Withdrawal whitelist enforcement before execution
- Re-quote / price-drift protection before write actions
- SQLite-backed execution sessions

## Environment

Required for native OKX `Convert` / `Asset` actions:

```bash
export OKX_API_KEY=...
export OKX_SECRET_KEY=...
export OKX_PASSPHRASE=...
```

Optional:

```bash
export DATABASE_PATH=./data/omni_chain_agent.sqlite
export OKX_API_BASE_URL=https://www.okx.com
export OKX_SIMULATED=false
export ATK_COMMAND=./node_modules/.bin/okx-trade-mcp
export ATK_ARGS='["--modules","market,spot,account","--profile","live"]'
export ATK_CWD=
export PRICE_DRIFT_BPS=50
export ALLOWED_WITHDRAWAL_ADDRESSES="base:0xabc...,0xdef...,solana:9xQe..."
```

`ATK_ARGS` supports either a JSON string array or a shell-style string.

## Run

```bash
npm install
npm run build
npm start
```

For local development:

```bash
npm run dev
```

## Tool contract

### `intent_plan`

Input:

```json
{
  "prompt": "我有 5000 USDT，帮我换成 ETH 并提到 0x... Base 链地址，要求手续费最低。"
}
```

or a structured `intent` object matching `IntentRequest`.

### `intent_execute`

Input:

```json
{
  "sessionId": "session_xxx",
  "confirm": true
}
```

### `intent_status`

Input:

```json
{
  "sessionId": "session_xxx",
  "refresh": true
}
```

## Verification

```bash
npm run typecheck
npm test
```
