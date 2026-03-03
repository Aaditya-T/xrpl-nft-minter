import IORedis from 'ioredis';
import { getXrplClient } from '../lib/xrplClient.js';
import { getWallet, submitAndVerify } from '../services/mintService.js';
import { config } from '../config.js';

const TICKET_POOL_KEY = 'nft-mint:ticket-pool';
const REFILL_INTERVAL_MS = config.ticket.refillIntervalMs || 5_000;

let redis = null;
let refillTimer = null;
let isStopping = false;
let refillInProgress = false;
const refillHealth = {
  lastSyncAt: null,
  lastSyncCount: 0,
  lastSyncPages: 0,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastCreatedCount: 0,
  lastErrorAt: null,
  lastErrorCode: null,
  lastErrorMessage: null,
};

function extractLedgerCode(err) {
  const msg = String(err?.message || err || '');
  const match = msg.match(/\b(te[cflm]|ter)[A-Z_]+\b/);
  return match ? match[0] : null;
}

function getRedis() {
  if (!redis) {
    redis = new IORedis(config.redis.url, { maxRetriesPerRequest: null });
  }
  return redis;
}

async function fetchLedgerTickets(client, account) {
  let marker = undefined;
  let pages = 0;
  const sequences = [];
  do {
    const response = await client.request({
      command: 'account_objects',
      account,
      type: 'ticket',
      ledger_index: 'validated',
      marker,
      limit: 400,
    });
    pages += 1;
    const objects = response.result.account_objects || [];
    for (const obj of objects) {
      if (typeof obj.TicketSequence === 'number') {
        sequences.push(obj.TicketSequence);
      }
    }
    marker = response.result.marker;
  } while (marker);

  const uniqueSorted = Array.from(new Set(sequences)).sort((a, b) => a - b);
  return { sequences: uniqueSorted, pages };
}

/** Sync ticket pool from ledger: fetch existing tickets via account_objects and push to Redis. */
export async function syncFromLedger() {
  if (!config.ticket.enabled) return;
  const client = await getXrplClient();
  const wallet = getWallet();
  const r = getRedis();

  const { sequences, pages } = await fetchLedgerTickets(client, wallet.classicAddress);
  refillHealth.lastSyncAt = new Date().toISOString();
  refillHealth.lastSyncCount = sequences.length;
  refillHealth.lastSyncPages = pages;

  await r.del(TICKET_POOL_KEY);
  for (const seq of sequences) {
    await r.rpush(TICKET_POOL_KEY, String(seq));
  }
  console.log(`[TicketRefill] Synced ${sequences.length} ticket(s) from ledger across ${pages} page(s)`);
}

/** Create tickets via TicketCreate and push their TicketSequence values to Redis. */
function isRetryableRefillError(err) {
  const msg = String(err?.message || err || '');
  return (
    msg.includes('tefPAST_SEQ') ||
    msg.includes('LastLedgerSequence') ||
    msg.includes("transaction's LastLedgerSequence")
  );
}

async function submitTicketCreate(client, wallet, sequence, toCreate) {
  const tx = {
    TransactionType: 'TicketCreate',
    Account: wallet.classicAddress,
    Sequence: sequence,
    TicketCount: toCreate,
  };
  let prepared = await client.autofill(tx);
  const currentLedger = await client.getLedgerIndex();
  prepared = {
    ...prepared,
    LastLedgerSequence: currentLedger + (config.ticket.refillLastLedgerSequenceOffset || 300),
  };
  const signed = wallet.sign(prepared);
  await submitAndVerify(client, signed);
  return sequence;
}

async function createAndPushTickets() {
  const client = await getXrplClient();
  const wallet = getWallet();
  const r = getRedis();

  const poolSize = await r.llen(TICKET_POOL_KEY);
  if (poolSize >= config.ticket.poolMax) return;

  const accountInfo = await client.request({
    command: 'account_info',
    account: wallet.classicAddress,
    ledger_index: 'current',
  });
  const { sequences } = await fetchLedgerTickets(client, wallet.classicAddress);
  const ledgerTicketCount = sequences.length;
  const sequence = accountInfo.result.account_data.Sequence;

  const toCreate = Math.min(
    config.ticket.refillBatch,
    config.ticket.poolMax - poolSize,
    Math.max(0, 250 - ledgerTicketCount)
  );
  if (toCreate <= 0) return;

  let sequenceUsed = sequence;
  try {
    sequenceUsed = await submitTicketCreate(client, wallet, sequence, toCreate);
  } catch (err) {
    if (!isRetryableRefillError(err)) throw err;
    // Sequence/ledger window can go stale under heavy load; refresh and retry once.
    const freshInfo = await client.request({
      command: 'account_info',
      account: wallet.classicAddress,
      ledger_index: 'current',
    });
    const freshSequence = freshInfo.result.account_data.Sequence;
    sequenceUsed = await submitTicketCreate(client, wallet, freshSequence, toCreate);
  }

  for (let i = 1; i <= toCreate; i++) {
    await r.rpush(TICKET_POOL_KEY, String(sequenceUsed + i));
  }
  refillHealth.lastCreatedCount = toCreate;
  refillHealth.lastSuccessAt = new Date().toISOString();
  refillHealth.lastErrorAt = null;
  refillHealth.lastErrorCode = null;
  refillHealth.lastErrorMessage = null;
  console.log(`[TicketRefill] Created ${toCreate} ticket(s), pool size now ${poolSize + toCreate}`);
}

async function refill() {
  if (!config.ticket.enabled) return;
  if (refillInProgress) return;
  refillInProgress = true;
  refillHealth.lastAttemptAt = new Date().toISOString();
  try {
    // Do NOT sync from ledger here: that overwrites Redis with ledger count and
    // (1) makes pool always look full so we never create more, (2) re-adds tickets
    // already popped by workers (double-use). Only sync at startup; here just top up.
    await createAndPushTickets();
  } catch (err) {
    if (isStopping) return;
    const code = extractLedgerCode(err);
    refillHealth.lastErrorAt = new Date().toISOString();
    refillHealth.lastErrorCode = code;
    refillHealth.lastErrorMessage = err?.message || String(err);
    if (code === 'tecDIR_FULL') {
      console.error('[TicketRefill] Error: tecDIR_FULL. Account owner directory is full (likely uncleared offers/NFT objects). Run /test/reset cleanup and let expiration processor drain.');
    }
    console.error('[TicketRefill] Error:', err?.message || err);
  } finally {
    refillInProgress = false;
  }
}

export function startTicketRefill() {
  if (!config.ticket.enabled) return;
  isStopping = false;
  getRedis();
  refillTimer = setInterval(refill, REFILL_INTERVAL_MS);
  syncFromLedger()
    .then(() => refill())
    .catch((err) => console.error('[TicketRefill] Startup sync error:', err?.message || err));
  console.log('[TicketRefill] Started (interval %ds)', REFILL_INTERVAL_MS / 1000);
}

export function stopTicketRefill() {
  isStopping = true;
  if (refillTimer) {
    clearInterval(refillTimer);
    refillTimer = null;
  }
  if (redis) {
    redis.disconnect();
    redis = null;
  }
  console.log('[TicketRefill] Stopped');
}

/** Atomically pop one ticket sequence from the pool. Returns number or null if empty. */
export async function popTicket() {
  if (!config.ticket.enabled) return null;
  const r = getRedis();
  const value = await r.lpop(TICKET_POOL_KEY);
  if (value == null) return null;
  const num = parseInt(value, 10);
  return Number.isInteger(num) ? num : null;
}

/** Current pool size (number of tickets in Redis). */
export async function getPoolSize() {
  if (!config.ticket.enabled) return 0;
  const r = getRedis();
  return r.llen(TICKET_POOL_KEY);
}

export function getTicketRefillHealth() {
  return {
    ...refillHealth,
    refillInProgress,
  };
}
