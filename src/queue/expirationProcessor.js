import { getDb } from '../db/client.js';
import { cancelOffer, burnNft } from '../services/mintService.js';
import { addExpirationJob } from './mintQueue.js';
import { config } from '../config.js';

let schedulerInterval = null;

const EXPIRED_MINTS_QUERY = `
  SELECT id, nft_offer_id, nft_id
  FROM mint_requests
  WHERE status = 'minted'
    AND (
      (expires_at GLOB '[0-9]*' AND CAST(expires_at AS INTEGER) <= CAST(strftime('%s','now') AS INTEGER))
      OR
      (expires_at IS NOT NULL AND expires_at NOT GLOB '[0-9]*' AND CAST(strftime('%s', expires_at) AS INTEGER) <= CAST(strftime('%s','now') AS INTEGER))
    )
`;

export async function processExpirationJob(job) {
  const { mintRequestId, nftOfferId, nftId } = job.data;
  const db = getDb();

  try {
    if (nftOfferId) {
      await cancelOffer(nftOfferId);
    }
    if (nftId) {
      try {
        await burnNft(nftId);
      } catch (burnErr) {
        console.warn(`Burn failed for mint ${mintRequestId}:`, burnErr.message);
      }
    }

    const updateExpired = db.prepare(`
      UPDATE mint_requests SET
        status = 'expired',
        updated_at = datetime('now')
      WHERE id = ?
    `);
    updateExpired.run(mintRequestId);

    return { success: true };
  } catch (err) {
    const errMsg = err.message || String(err);
    console.error(`[Expiration Job ${mintRequestId}] Failed:`, errMsg);
    const updateFailed = db.prepare(`
      UPDATE mint_requests SET
        error_message = ?,
        updated_at = datetime('now')
      WHERE id = ?
    `);
    updateFailed.run(errMsg, mintRequestId);
    throw err;
  }
}

export function startExpirationScheduler() {
  const intervalMs = config.offer.processorIntervalMinutes * 60 * 1000;

  if (schedulerInterval) {
    clearInterval(schedulerInterval);
  }

  schedulerInterval = setInterval(async () => {
    const db = getDb();
    const expired = db.prepare(EXPIRED_MINTS_QUERY).all();

    for (const row of expired) {
      db.prepare("UPDATE mint_requests SET status = 'expiring', updated_at = datetime('now') WHERE id = ?").run(row.id);
      await addExpirationJob(row.id, row.nft_offer_id, row.nft_id);
    }
  }, intervalMs);
}

export function stopExpirationScheduler() {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
  }
}

export function getExpirationBacklogCount() {
  const db = getDb();
  const row = db.prepare(`SELECT COUNT(*) AS n FROM (${EXPIRED_MINTS_QUERY})`).get();
  return Number(row?.n || 0);
}
