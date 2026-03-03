import { Router } from 'express';
import * as xrpl from 'xrpl';
import { getDb } from '../db/client.js';
import { getXrplClient } from '../lib/xrplClient.js';
import { burnNft, cancelOffer, submitAndVerify } from '../services/mintService.js';
import { addMintJob, mintQueue } from '../queue/mintQueue.js';
import { config } from '../config.js';
import { startRun as timingStartRun, reset as timingReset } from '../timing.js';

const router = Router();
const AUTHORIZED_MINTER_TEMPLATE_URI =
  'https://ipfs.xrp.cafe/ipfs/bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';

function isMissingLedgerObjectError(err) {
  const msg = String(err?.message || err || '');
  return (
    msg.includes('tecOBJECT_NOT_FOUND') ||
    msg.includes('does not exist') ||
    msg.includes('could not be found')
  );
}

async function cleanupTrackedLedgerObjects(db) {
  const rows = db.prepare(`
    SELECT id, nft_offer_id, nft_id
    FROM mint_requests
    WHERE status IN ('minted', 'expiring')
      AND (nft_offer_id IS NOT NULL OR nft_id IS NOT NULL)
    ORDER BY id ASC
  `).all();

  const summary = {
    tracked: rows.length,
    offerCancelAttempted: 0,
    offerCancelSuccess: 0,
    offerCancelSkippedMissing: 0,
    offerCancelFailed: 0,
    burnAttempted: 0,
    burnSuccess: 0,
    burnSkippedMissing: 0,
    burnFailed: 0,
  };

  for (const row of rows) {
    if (row.nft_offer_id) {
      summary.offerCancelAttempted += 1;
      try {
        await cancelOffer(row.nft_offer_id);
        summary.offerCancelSuccess += 1;
      } catch (err) {
        if (isMissingLedgerObjectError(err)) {
          summary.offerCancelSkippedMissing += 1;
        } else {
          summary.offerCancelFailed += 1;
        }
      }
    }
    if (row.nft_id) {
      summary.burnAttempted += 1;
      try {
        await burnNft(row.nft_id);
        summary.burnSuccess += 1;
      } catch (err) {
        if (isMissingLedgerObjectError(err)) {
          summary.burnSkippedMissing += 1;
        } else {
          summary.burnFailed += 1;
        }
      }
    }
  }
  return summary;
}

/** POST /test/setup - Generate and fund 2-3 wallets on testnet. Returns addresses only (no secrets). */
router.post('/setup', async (req, res) => {
  try {
    const walletCount = Math.min(Math.max(parseInt(req.body.walletCount, 10) || 3, 2), 5);
    const client = await getXrplClient();
    const wallets = [];

    for (let i = 0; i < walletCount; i++) {
      const { wallet, balance } = await client.fundWallet();
      wallets.push({ address: wallet.address, balance: balance || 0 });
      if (i < walletCount - 1) {
        await new Promise((r) => setTimeout(r, 1500));
      }
    }

    res.json({
      message: `${wallets.length} wallet(s) funded`,
      wallets: wallets.map((w) => ({ address: w.address, balance: w.balance })),
    });
  } catch (err) {
    console.error('Test setup error:', err);
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

/** POST /test/run - Enqueue totalRequests mints from walletAddresses with random template selection. */
router.post('/run', async (req, res) => {
  try {
    const { walletAddresses, totalRequests, templateIds: requestedTemplateIds } = req.body;

    if (!Array.isArray(walletAddresses) || walletAddresses.length === 0) {
      return res.status(400).json({ error: 'walletAddresses must be a non-empty array' });
    }

    const numRequests = parseInt(totalRequests, 10);
    if (!Number.isInteger(numRequests) || numRequests < 1 || numRequests > 10000) {
      return res.status(400).json({ error: 'totalRequests must be an integer between 1 and 10000' });
    }

    const db = getDb();
    let templateIds;
    if (Array.isArray(requestedTemplateIds) && requestedTemplateIds.length > 0) {
      const placeholders = requestedTemplateIds.map(() => '?').join(',');
      const rows = db
        .prepare(
          `SELECT id FROM nft_templates WHERE id IN (${placeholders}) AND minting_fee_drops IS NOT NULL AND minting_fee_drops != ''`
        )
        .all(...requestedTemplateIds.map((id) => parseInt(id, 10)));
      templateIds = rows.map((r) => r.id);
    } else {
      const templateRows = db
        .prepare(
          "SELECT id FROM nft_templates WHERE minting_fee_drops IS NOT NULL AND minting_fee_drops != ''"
        )
        .all();
      templateIds = templateRows.map((r) => r.id);
    }
    if (templateIds.length === 0) {
      return res.status(400).json({ error: 'No NFT templates with minting fee in database' });
    }

    const insert = db.prepare(`
      INSERT INTO mint_requests (payer_address, nft_template_id, status)
      VALUES (?, ?, 'pending')
    `);

    const BATCH = 100;
    let enqueued = 0;
    let firstMintRequestId = null;
    let lastMintRequestId = null;

    for (let offset = 0; offset < numRequests; offset += BATCH) {
      const batchSize = Math.min(BATCH, numRequests - offset);
      const promises = [];

      for (let i = 0; i < batchSize; i++) {
        const payerAddress = walletAddresses[Math.floor(Math.random() * walletAddresses.length)];
        const nftTemplateId = templateIds[Math.floor(Math.random() * templateIds.length)];
        const result = insert.run(payerAddress, nftTemplateId);
        const mintRequestId = result.lastInsertRowid;
        if (firstMintRequestId === null) firstMintRequestId = mintRequestId;
        lastMintRequestId = mintRequestId;
        promises.push(addMintJob(mintRequestId, payerAddress, nftTemplateId));
        enqueued++;
      }

      await Promise.all(promises);
    }

    timingStartRun(enqueued);

    res.json({
      enqueued,
      firstMintRequestId: firstMintRequestId ?? undefined,
      lastMintRequestId: lastMintRequestId ?? undefined,
      message: `Enqueued ${enqueued} mint request(s) from ${walletAddresses.length} wallet(s) across ${templateIds.length} template(s)`,
    });
  } catch (err) {
    console.error('Test run error:', err);
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

/** POST /test/setup-authorized-minter - Create issuer, set marketplace as authorized minter, add template. */
router.post('/setup-authorized-minter', async (req, res) => {
  try {
    const client = await getXrplClient();
    const { wallet: issuerWallet } = await client.fundWallet();
    const marketplaceAddress = config.xrpl.marketplaceAddress;
    if (!marketplaceAddress) {
      return res.status(500).json({ error: 'MARKETPLACE_ADDRESS not configured' });
    }

    const accountSetTx = {
      TransactionType: 'AccountSet',
      Account: issuerWallet.classicAddress,
      NFTokenMinter: marketplaceAddress,
      SetFlag: xrpl.AccountSetAsfFlags.asfAuthorizedNFTokenMinter,
    };
    const prepared = await client.autofill(accountSetTx);
    const signed = issuerWallet.sign(prepared);
    await submitAndVerify(client, signed);

    const db = getDb();
    const insert = db.prepare(`
      INSERT INTO nft_templates (issuer_address, uri, nftoken_taxon, transfer_fee, flags, minting_fee_drops, collection_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertResult = insert.run(
      issuerWallet.classicAddress,
      AUTHORIZED_MINTER_TEMPLATE_URI,
      0,
      5000,
      8,
      '10000000',
      null
    );
    const templateId = insertResult.lastInsertRowid;

    res.json({
      message: 'Authorized minter setup complete: issuer set NFTokenMinter to marketplace, template added.',
      issuerAddress: issuerWallet.classicAddress,
      templateId,
    });
  } catch (err) {
    console.error('Setup authorized minter error:', err);
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

/** POST /test/reset - Delete all mint_requests and clear the mint queue (keeps nft_templates).
 *  Body: { cleanup: true } (default) to cancel offers + burn NFTs on ledger first (slow);
 *  { cleanup: false } for a fast reset (DB + queue only, no ledger calls).
 */
router.post('/reset', async (req, res) => {
  try {
    const doCleanup = req.body?.cleanup !== false;
    timingReset();
    const db = getDb();
    const countResult = db.prepare('SELECT COUNT(*) as n FROM mint_requests').get();
    await mintQueue.pause();
    const cleanup = doCleanup
      ? await cleanupTrackedLedgerObjects(db)
      : { skipped: true, reason: 'cleanup disabled (fast reset)' };
    const deleted = db.prepare('DELETE FROM mint_requests').run();
    await mintQueue.obliterate({ force: true });
    await mintQueue.resume();
    res.json({
      message: doCleanup
        ? 'Reset complete: DB-tracked ledger objects cleaned, then mint requests/queue cleared.'
        : 'Reset complete: mint requests and queue cleared (ledger cleanup skipped).',
      mintRequestsDeleted: deleted.changes ?? countResult.n,
      cleanup,
    });
  } catch (err) {
    console.error('Reset error:', err);
    try {
      await mintQueue.resume();
    } catch (_) {}
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

export default router;
