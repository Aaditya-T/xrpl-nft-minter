import { getDb } from '../db/client.js';
import { mintNft } from '../services/mintService.js';
import { getJobCounts } from './mintQueue.js';
import { markTicketWaitEnd, markTicketWaitStart } from './ticketMetrics.js';
import { popTicket } from './ticketRefill.js';
import { config } from '../config.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireTicketSequence(mintRequestId) {
  const pollMs = Math.max(50, config.ticket.waitForTicketPollMs || 250);
  let attempts = 0;
  let ended = false;
  const startedAt = Date.now();
  markTicketWaitStart();
  try {
    while (true) {
      const ticketSequence = await popTicket();
      if (ticketSequence != null) {
        const waitedMs = Date.now() - startedAt;
        markTicketWaitEnd(waitedMs);
        ended = true;
        return { ticketSequence, waitedMs };
      }
      attempts += 1;
      if (attempts % 40 === 0) {
        console.log(`[Mint Job ${mintRequestId}] Waiting for available ticket...`);
      }
      await sleep(pollMs);
    }
  } finally {
    if (!ended) {
      markTicketWaitEnd(0);
    }
  }
}

export async function processMintJob(job) {
  const { mintRequestId, payerAddress, nftTemplateId } = job.data;
  const db = getDb();

  const mintRequest = db.prepare('SELECT * FROM mint_requests WHERE id = ?').get(mintRequestId);
  if (!mintRequest) {
    throw new Error(`Mint request ${mintRequestId} not found`);
  }

  const template = db.prepare('SELECT * FROM nft_templates WHERE id = ?').get(nftTemplateId);
  if (!template) {
    throw new Error(`NFT template ${nftTemplateId} not found`);
  }

  const updateProcessing = db.prepare(
    "UPDATE mint_requests SET status = 'processing', updated_at = datetime('now') WHERE id = ?"
  );
  updateProcessing.run(mintRequestId);

  let ticketSequence = null;
  if (config.ticket.enabled) {
    const { waiting } = await getJobCounts();
    const highConcurrency = (config.ticket.workerConcurrency || 1) > 1;
    const shouldUseTicket = highConcurrency || waiting > config.ticket.queueThreshold;
    if (shouldUseTicket) {
      // With concurrent workers, sequential fallback can cause sequence contention.
      // Always wait for a ticket instead of falling back to account sequence mode.
      const acquired = await acquireTicketSequence(mintRequestId);
      ticketSequence = acquired.ticketSequence;
      if (acquired.waitedMs > 0) {
        console.log(`[Mint Job ${mintRequestId}] Acquired ticket ${ticketSequence} after ${acquired.waitedMs}ms wait`);
      }
    }
  }

  try {
    const result = await mintNft({
      template: {
        issuer_address: template.issuer_address,
        uri: template.uri,
        nftoken_taxon: template.nftoken_taxon,
        transfer_fee: template.transfer_fee,
        flags: template.flags,
        minting_fee_drops: template.minting_fee_drops,
      },
      payerAddress,
      ticketSequence,
    });

    const expiresAtEpoch = Math.floor(Date.now() / 1000) + config.offer.expirationMinutes * 60;

    const updateSuccess = db.prepare(`
      UPDATE mint_requests SET
        status = 'minted',
        mint_tx_hash = ?,
        nft_offer_id = ?,
        nft_id = ?,
        expires_at = ?,
        updated_at = datetime('now')
      WHERE id = ?
    `);
    updateSuccess.run(
      result.txHash,
      result.nftOfferId,
      result.nftId,
      String(expiresAtEpoch),
      mintRequestId
    );

    console.log(`[Mint Job ${mintRequestId}] Success | txHash=${result.txHash} | payer=${payerAddress?.slice(0, 12)}…`);
    return { success: true, txHash: result.txHash, nftOfferId: result.nftOfferId };
  } catch (err) {
    const errMsg = err.message || String(err);
    console.error(`[Mint Job ${mintRequestId}] Failed | error=${errMsg} | payer=${payerAddress?.slice(0, 12)}…`);
    const updateFailed = db.prepare(`
      UPDATE mint_requests SET
        status = 'failed',
        error_message = ?,
        updated_at = datetime('now')
      WHERE id = ?
    `);
    updateFailed.run(errMsg, mintRequestId);
    throw err;
  }
}
