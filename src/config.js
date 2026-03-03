import dotenv from 'dotenv';

dotenv.config();

export const config = {
  xrpl: {
    nodeUrl: process.env.XRPL_NODE_URL || 'wss://s.altnet.rippletest.net:51233',
    minterWalletSecret: process.env.MINTER_WALLET_SECRET,
    marketplaceAddress: process.env.MARKETPLACE_ADDRESS,
  },
  redis: {
    url: process.env.REDIS_URL || 'redis://localhost:6379',
  },
  db: {
    url: process.env.DATABASE_URL || './data/mints.db',
  },
  offer: {
    expirationMinutes: parseInt(process.env.OFFER_EXPIRATION_MINUTES || '60', 10),
    processorIntervalMinutes: parseInt(process.env.EXPIRATION_PROCESSOR_INTERVAL_MINUTES || '5', 10),
  },
  queue: {
    jobAttempts: parseInt(process.env.JOB_ATTEMPTS || '1', 10),
  },
  tx: {
    verifyInitialWaitMs: parseInt(process.env.TX_VERIFY_INITIAL_WAIT_MS || '3000', 10),
    verifyPollMs: parseInt(process.env.TX_VERIFY_POLL_MS || '3000', 10),
    verifyMaxPoll: parseInt(process.env.TX_VERIFY_MAX_POLL || '200', 10),
  },
  ticket: {
    enabled: process.env.TICKET_MODE === 'true',
    queueThreshold: parseInt(process.env.TICKET_QUEUE_THRESHOLD || '5', 10),
    poolMax: Math.min(parseInt(process.env.TICKET_POOL_MAX || '200', 10), 250),
    refillBatch: parseInt(process.env.TICKET_REFILL_BATCH || '10', 10),
    refillIntervalMs: parseInt(process.env.TICKET_REFILL_INTERVAL_MS || '5000', 10),
    waitForTicketPollMs: parseInt(process.env.TICKET_WAIT_FOR_TICKET_POLL_MS || '250', 10),
    workerConcurrency: parseInt(process.env.TICKET_WORKER_CONCURRENCY || '200', 10),
    /** Ledger window for ticket-mode mints (default 150 ~5–7 min); avoids tefPAST_SEQ when many txns in flight */
    lastLedgerSequenceOffset: parseInt(process.env.TICKET_LAST_LEDGER_SEQUENCE_OFFSET || '150', 10),
    /** Wider ledger window for TicketCreate refill txns to avoid tefPAST_SEQ under load */
    refillLastLedgerSequenceOffset: parseInt(process.env.TICKET_REFILL_LAST_LEDGER_SEQUENCE_OFFSET || '300', 10),
  },
  port: parseInt(process.env.PORT || '3000', 10),
};
