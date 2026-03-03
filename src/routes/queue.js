import { Router } from 'express';
import { getDb } from '../db/client.js';
import { getWaitingJobs, getQueueStats } from '../queue/mintQueue.js';
import { getExpirationBacklogCount } from '../queue/expirationProcessor.js';
import { getTicketWaitStats } from '../queue/ticketMetrics.js';
import { getPoolSize, getTicketRefillHealth } from '../queue/ticketRefill.js';
import { getStatus as getTimingStatus } from '../timing.js';
import { config } from '../config.js';

const router = Router();

const AVG_PROCESSING_TIME_MS = 15000;

router.get('/templates', async (req, res) => {
  try {
    const db = getDb();
    const templates = db.prepare('SELECT id, uri, nftoken_taxon, minting_fee_drops FROM nft_templates ORDER BY id').all();
    res.json(templates);
  } catch (err) {
    console.error('Templates error:', err);
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});
const processingTimes = [];

router.get('/mint-status/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) {
      return res.status(400).json({ error: 'Invalid mint request ID' });
    }

    const db = getDb();
    const mintRequest = db.prepare('SELECT * FROM mint_requests WHERE id = ?').get(id);

    if (!mintRequest) {
      return res.status(404).json({ error: 'Mint request not found' });
    }

    const template = db.prepare('SELECT * FROM nft_templates WHERE id = ?').get(mintRequest.nft_template_id);

    res.json({
      id: mintRequest.id,
      status: mintRequest.status,
      payerAddress: mintRequest.payer_address,
      mintTxHash: mintRequest.mint_tx_hash,
      nftOfferId: mintRequest.nft_offer_id,
      mintingFeeDrops: template?.minting_fee_drops,
      expiresAt: mintRequest.expires_at,
      errorMessage: mintRequest.error_message,
      createdAt: mintRequest.created_at,
    });
  } catch (err) {
    console.error('Mint status error:', err);
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

router.get('/queue/stats', async (req, res) => {
  try {
    const stats = await getQueueStats();
    const db = getDb();
    const statusCounts = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status = 'minted' THEN 1 ELSE 0 END) AS minted,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM mint_requests`
      )
      .get();
    const ticketMode = config.ticket?.enabled ?? false;
    const ticketPoolSize = ticketMode ? await getPoolSize() : 0;
    const ticketWait = ticketMode ? getTicketWaitStats() : null;
    const ticketRefill = ticketMode ? getTicketRefillHealth() : null;
    const expirationBacklog = getExpirationBacklogCount();
    const completed = Number(statusCounts?.minted || 0);
    const failed = Number(statusCounts?.failed || 0);
    const timing = getTimingStatus(completed, failed);
    res.json({
      ...stats,
      // Dashboard "completed/failed" should reflect mint outcomes, independent of queue internals.
      completed,
      failed,
      ticketMode,
      ticketPoolSize,
      ticketWait,
      ticketRefill,
      expirationBacklog,
      timing,
    });
  } catch (err) {
    console.error('Queue stats error:', err);
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

router.get('/queue/:address', async (req, res) => {
  try {
    const { address } = req.params;
    const waitingJobs = await getWaitingJobs();

    let position = 0;
    for (let i = 0; i < waitingJobs.length; i++) {
      if (waitingJobs[i].data?.payerAddress === address) {
        position = i + 1;
        break;
      }
    }

    const avgTime = processingTimes.length > 0
      ? processingTimes.reduce((a, b) => a + b, 0) / processingTimes.length
      : AVG_PROCESSING_TIME_MS;
    const estimatedWaitMs = position > 0 ? (position - 1) * avgTime : 0;

    res.json({
      address,
      queuePosition: position,
      estimatedWaitSeconds: Math.round(estimatedWaitMs / 1000),
      totalWaiting: waitingJobs.length,
    });
  } catch (err) {
    console.error('Queue status error:', err);
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

router.get('/mint-requests/recent', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit, 10) || 20, 100);
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT id, status, payer_address, nft_template_id, mint_tx_hash, created_at, updated_at
         FROM mint_requests
         ORDER BY updated_at DESC, id DESC
         LIMIT ?`
      )
      .all(limit);
    res.json(rows);
  } catch (err) {
    console.error('Recent mints error:', err);
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

export function recordProcessingTime(ms) {
  processingTimes.push(ms);
  if (processingTimes.length > 100) {
    processingTimes.shift();
  }
}

export default router;
