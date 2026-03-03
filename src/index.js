import express from 'express';
import cors from 'cors';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { config } from './config.js';
import { getXrplClient, disconnectXrpl } from './lib/xrplClient.js';
import { getDb, closeDb } from './db/client.js';
import { createWorker } from './queue/mintQueue.js';
import { startExpirationScheduler, stopExpirationScheduler } from './queue/expirationProcessor.js';
import { startTicketRefill, stopTicketRefill } from './queue/ticketRefill.js';
import mintRequestRouter from './routes/mintRequest.js';
import queueRouter from './routes/queue.js';
import testRunnerRouter from './routes/testRunner.js';
import { recordProcessingTime } from './routes/queue.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(join(__dirname, '..', 'public')));

app.use('/mint-request', mintRequestRouter);
app.use('/test', testRunnerRouter);
app.use('/', queueRouter);

app.get('/health', async (req, res) => {
  try {
    const db = getDb();
    db.prepare('SELECT 1').get();
    res.json({ status: 'ok', db: 'connected' });
  } catch (err) {
    res.status(503).json({ status: 'error', error: err.message });
  }
});

async function main() {
  if (!config.xrpl.minterWalletSecret || !config.xrpl.marketplaceAddress) {
    console.error('Missing MINTER_WALLET_SECRET or MARKETPLACE_ADDRESS in environment');
    process.exit(1);
  }

  getDb();

  await getXrplClient();
  console.log('Connected to XRPL');

  const worker = createWorker();
  let server = null;
  let isShuttingDown = false;

  worker.on('completed', (job) => {
    if (job.name === 'mint' && job.returnvalue?.success) {
      const duration = job.finishedOn - job.processedOn;
      recordProcessingTime(duration);
    }
  });

  worker.on('failed', (job, err) => {
    console.error(`[Worker] Job ${job?.id} (${job?.name}) failed after ${job?.attemptsMade} attempt(s):`, err?.message || err);
  });

  startExpirationScheduler();
  console.log('Expiration scheduler started');

  startTicketRefill();

  server = app.listen(config.port, () => {
    console.log(`Server listening on port ${config.port}`);
    console.log(`POST /mint-request - Submit mint request`);
    console.log(`GET /mint-status/:id - Get mint status`);
    console.log(`GET /queue/stats - Queue stats for test dashboard`);
    console.log(`GET /:address - Get queue position for address`);
    console.log(`POST /test/setup - Fund test wallets`);
    console.log(`POST /test/run - Run load test`);
    console.log(`POST /test/setup-authorized-minter - Setup authorized minter scenario`);
    console.log(`GET /health - Health check`);
  });

  const shutdown = async (signal) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`Shutting down (${signal || 'signal'})...`);

    // Prevent hanging forever on external resources during shutdown.
    const forceExitTimer = setTimeout(() => {
      console.error('Forced shutdown timeout reached');
      process.exit(1);
    }, 10_000);
    forceExitTimer.unref();

    try {
      stopTicketRefill();
      stopExpirationScheduler();

      if (server) {
        await new Promise((resolve) => server.close(resolve));
      }

      // Stop fetching more jobs, then close worker and shared resources.
      await worker.pause(true);
      await worker.close();
      await disconnectXrpl();
      closeDb();

      clearTimeout(forceExitTimer);
      process.exit(0);
    } catch (err) {
      console.error('Shutdown error:', err?.message || err);
      clearTimeout(forceExitTimer);
      process.exit(1);
    }
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Startup error:', err);
  process.exit(1);
});
