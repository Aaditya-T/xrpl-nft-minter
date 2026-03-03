# XRPL NFT Minter Sequencer

A Node.js service for high-throughput XRPL NFT minting. It uses a Redis-backed queue (BullMQ) for job processing and supports **ticket mode** for parallel mints (many in-flight transactions without sequence collisions). Payment is bundled in the mint offer (Destination + Amount); users pay when they accept the offer.

> **⚠️ Reference / tutorial only — use at your own risk in production.**  
> This repo is an **example and reference implementation**, not a production-ready NFT marketplace. A full marketplace must handle many additional concerns (e.g. brokered NFTs, orphaned offers, dispute handling, compliance, and operational hardening). If you plan to build on this or need help extending it, please contact the developer.

---

## Features

- **Queue-based minting**: BullMQ worker processes mint jobs; strict FIFO in non-ticket mode, parallel in ticket mode.
- **Ticket mode**: Pre-create XRPL tickets and use them for mints so many transactions can be submitted in parallel without sequence conflicts. Configurable pool size, refill batch, and worker concurrency.
- **Bundled payment**: NFTokenMint with Destination + Amount; the user pays the minting fee when accepting the offer.
- **Offer expiration**: Configurable offer TTL; a background job cancels expired offers and burns orphaned NFTs.
- **Load test dashboard**: Generate testnet wallets, enqueue hundreds or thousands of mints, and watch live stats plus **load-test timing** (duration from “Run load test” until all NFTs are minted).
- **Authorized minter**: Support for minting on behalf of other issuers (issuer sets `NFTokenMinter` to your marketplace).
- **Reset options**: Fast reset (DB + queue only) or full reset with ledger cleanup (cancel offers, burn NFTs).

---

## Prerequisites

- **Node.js** 18+
- **Redis** (for BullMQ)
- **XRPL** testnet (or mainnet) wallet; you need `MINTER_WALLET_SECRET` and `MARKETPLACE_ADDRESS` in `.env`

---

## Quick start

```bash
npm install
cp .env.example .env
# Edit .env: set MINTER_WALLET_SECRET, MARKETPLACE_ADDRESS, and any optional vars
npm run seed    # seed NFT templates if needed
npm start
```

- **Queue UI**: http://localhost:3000/ — submit mints, check queue position, mint status.
- **Load test dashboard**: http://localhost:3000/test.html — setup wallets, run load tests, live stats, timing.

---

## Configuration (environment variables)

All configuration is via environment variables (e.g. `.env`). Below is the full reference.

### Required

| Variable | Description |
|----------|-------------|
| `MINTER_WALLET_SECRET` | Secret key (seed) of the wallet that signs mint and ticket transactions. |
| `MARKETPLACE_ADDRESS` | Classic address of the marketplace/minter (usually the same as the minter wallet). Used as `Destination` in mint offers and for authorized-minter flows. |

### XRPL

| Variable | Default | Description |
|----------|---------|-------------|
| `XRPL_NODE_URL` | `wss://s.altnet.rippletest.net:51233` | XRPL WebSocket node URL (testnet or mainnet). |

### Redis & database

| Variable | Default | Description |
|----------|---------|-------------|
| `REDIS_URL` | `redis://localhost:6379` | Redis connection URL used by BullMQ. |
| `DATABASE_URL` | `./data/mints.db` | SQLite database path for mint requests and NFT templates. |

### Server

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | HTTP server port. |

### Offers & expiration

| Variable | Default | Description |
|----------|---------|-------------|
| `OFFER_EXPIRATION_MINUTES` | `60` | Minutes until a mint offer is considered expired. After that, the expiration job may cancel the offer and burn the NFT. |
| `EXPIRATION_PROCESSOR_INTERVAL_MINUTES` | `5` | How often (in minutes) the expiration job runs to process expired offers. |

### Queue (BullMQ)

| Variable | Default | Description |
|----------|---------|-------------|
| `JOB_ATTEMPTS` | `1` | Number of attempts per job (1 = no retry on failure). Increase (e.g. 3) for automatic retries. |

### Transaction verification (after submit)

After submitting a transaction, the service waits for it to be validated by polling the ledger. These control the wait/poll behavior.

| Variable | Default | Description |
|----------|---------|-------------|
| `TX_VERIFY_INITIAL_WAIT_MS` | `3000` | Milliseconds to wait before the first poll. |
| `TX_VERIFY_POLL_MS` | `3000` | Interval (ms) between subsequent polls. |
| `TX_VERIFY_MAX_POLL` | `200` | Maximum number of polls before giving up (avoids hanging forever on stuck txns). |

**Tuning**: Lower values (e.g. 2000/2000) can reduce latency when the network is fast; higher values reduce load on the node. Increasing `TX_VERIFY_MAX_POLL` gives more time for slow ledgers.

### Ticket mode (parallel mints)

When `TICKET_MODE=true`, the worker uses XRPL tickets so many mints can be in flight at once without sequence conflicts. Tickets are created in batches and consumed by mint jobs.

| Variable | Default | Description |
|----------|---------|-------------|
| `TICKET_MODE` | `false` | Set to `true` to enable ticket-based parallel minting. |
| `TICKET_QUEUE_THRESHOLD` | `5` | When waiting jobs exceed this count, the ticket refill logic is triggered (along with refill interval). |
| `TICKET_POOL_MAX` | `200` | Maximum number of tickets to hold in the pool (capped at 250 by the app). |
| `TICKET_REFILL_BATCH` | `10` | Number of tickets to create per refill batch. Larger batches = fewer TicketCreate txns but more tickets created at once. |
| `TICKET_REFILL_INTERVAL_MS` | `5000` | Minimum interval (ms) between refill runs. |
| `TICKET_WAIT_FOR_TICKET_POLL_MS` | `250` | How often (ms) workers waiting for a ticket poll the pool. Lower = faster reaction when tickets appear. |
| `TICKET_WORKER_CONCURRENCY` | `200` | BullMQ worker concurrency in ticket mode (number of concurrent mint jobs). |
| `TICKET_LAST_LEDGER_SEQUENCE_OFFSET` | `150` | Ledger count added to current ledger for mint txns’ `LastLedgerSequence`. Prevents `tefPAST_SEQ` when many txns are in flight (~5–7 min window at default). Increase under heavy load (e.g. 300). |
| `TICKET_REFILL_LAST_LEDGER_SEQUENCE_OFFSET` | `300` | Same idea for **TicketCreate** (refill) transactions. Kept larger so refill txns don’t expire while the queue is busy. |

**Tuning for throughput**: Increase `TICKET_POOL_MAX`, `TICKET_REFILL_BATCH`, and `TICKET_WORKER_CONCURRENCY` for higher parallelism; ensure refill keeps the pool filled (e.g. larger batch or shorter interval). If you see `tefPAST_SEQ`, increase the two `*_LAST_LEDGER_SEQUENCE_OFFSET` values.

---

## API overview

| Method | Path | Description |
|--------|------|-------------|
| POST | `/mint-request` | Submit mint: `{ payerAddress, nftTemplateId }`. Returns `mintRequestId`, `queuePosition`. |
| GET | `/mint-status/:id` | Mint status, `nftOfferId`, `expiresAt`, etc. |
| GET | `/queue/:address` | Queue position and estimated wait for a wallet address. |
| GET | `/queue/stats` | Queue stats (waiting, active, completed, failed) plus ticket/refill/expiry and **timing** for the current load test run. |
| GET | `/templates` | List NFT templates. |
| GET | `/health` | Health check. |
| POST | `/test/setup` | Test: fund 2–5 testnet wallets. |
| POST | `/test/run` | Test: enqueue N mints from given wallets (load test). Starts load-test timing. |
| POST | `/test/reset` | Test: clear mint_requests and queue. Body `{ cleanup: false }` = fast (DB + queue only); `{ cleanup: true }` = also cancel offers and burn NFTs on ledger (slow). |

---

## User flow (production)

1. **Request mint**: `POST /mint-request` with `{ payerAddress, nftTemplateId }`.
2. **Poll queue**: `GET /queue/:address` for position and estimated wait.
3. **Get offer**: `GET /mint-status/:id` returns `nftOfferId` when status is `minted`.
4. **Accept and pay**: User signs `NFTokenAcceptOffer` with `NFTokenSellOffer` = `nftOfferId` and submits. They pay the minting fee and receive the NFT atomically.

If the offer isn’t accepted before expiration, the expiration processor cancels the offer and burns the NFT.

---

## Load test & timing

1. Open **http://localhost:3000/test.html**.
2. **Setup wallets** (generates and funds 2–5 testnet wallets).
3. Set **Total mint requests** (e.g. 200 or 1000) and click **Run load test**.
4. **Timing** starts when you click Run and **ends when all enqueued NFTs have finished** (minted or failed). The dashboard shows **Load test duration** in the Live stats section (e.g. `95.00 s` when the run is complete).
5. **Reset data** clears the queue and DB; use “Also clean ledger” only when you want to cancel offers and burn NFTs on-chain (slower).

---

## Test report (benchmark)

The following result was achieved on XRPL **testnet** with **ticket mode** enabled and the settings below. You can tweak settings to get different throughput/latency.

**Result**: **1,000 NFTs minted in ~95 seconds** (ticket mode).

**Environment (relevant subset):**

```env
# Transaction verification
TX_VERIFY_INITIAL_WAIT_MS=3000
TX_VERIFY_POLL_MS=3000
TX_VERIFY_MAX_POLL=300

# Ticket mode
TICKET_MODE=true
TICKET_QUEUE_THRESHOLD=5
TICKET_POOL_MAX=200
TICKET_REFILL_BATCH=200
TICKET_REFILL_INTERVAL_MS=3000
TICKET_WAIT_FOR_TICKET_POLL_MS=200
TICKET_WORKER_CONCURRENCY=100
TICKET_LAST_LEDGER_SEQUENCE_OFFSET=300
TICKET_REFILL_LAST_LEDGER_SEQUENCE_OFFSET=500
```

**Rough throughput**: ~10.5 mints/second for 1,000 mints in 95 s. Throughput depends on network, node, and concurrency/refill settings. Increasing `TICKET_WORKER_CONCURRENCY`, `TICKET_POOL_MAX`, and `TICKET_REFILL_BATCH` (while keeping the pool filled) can push throughput higher; if you see `tefPAST_SEQ` or refill errors, increase the two `*_LAST_LEDGER_SEQUENCE_OFFSET` values or refill frequency.

---

## Authorized minter

To mint on behalf of another issuer, that issuer sets `NFTokenMinter` to your marketplace address via `AccountSet`. The dashboard’s “Authorized minter” section can create a test issuer and template; mints for that template use the `Issuer` field in NFTokenMint.

---

## Project layout (source)

- `src/index.js` — Express app, routes, worker and scheduler startup.
- `src/config.js` — Loads env and exposes config.
- `src/routes/mintRequest.js` — Mint submission and status.
- `src/routes/queue.js` — Queue stats, templates, mint-status, timing in stats.
- `src/routes/testRunner.js` — Test setup, run, reset; timing start/reset.
- `src/queue/mintQueue.js` — BullMQ queue and worker (with ticket-mode concurrency).
- `src/queue/processor.js` — Job handler: build mint tx, (optional) wait for ticket, submit, verify, update DB.
- `src/queue/ticketRefill.js` — Ticket pool refill (TicketCreate batches).
- `src/queue/expirationProcessor.js` — Periodic cancel/burn of expired offers.
- `src/timing.js` — Load-test timing (start on run, end when all mints finished).
- `src/services/mintService.js` — XRPL mint, cancel, burn, submit+verify helpers.
- `public/` — Queue UI (`index.html`), load test dashboard (`test.html`).
