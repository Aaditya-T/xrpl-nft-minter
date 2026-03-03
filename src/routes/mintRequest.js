import { Router } from 'express';
import { getDb } from '../db/client.js';
import { addMintJob, getWaitingJobs } from '../queue/mintQueue.js';

const router = Router();

router.post('/', async (req, res) => {
  try {
    const { payerAddress, nftTemplateId } = req.body;

    if (!payerAddress || !nftTemplateId) {
      return res.status(400).json({
        error: 'Missing required fields: payerAddress, nftTemplateId',
      });
    }

    const db = getDb();
    const template = db.prepare('SELECT * FROM nft_templates WHERE id = ?').get(nftTemplateId);

    if (!template) {
      return res.status(404).json({ error: 'NFT template not found' });
    }

    if (!template.minting_fee_drops) {
      return res.status(400).json({ error: 'Template has no minting fee configured' });
    }

    const insert = db.prepare(`
      INSERT INTO mint_requests (payer_address, nft_template_id, status)
      VALUES (?, ?, 'pending')
    `);
    const result = insert.run(payerAddress, nftTemplateId);
    const mintRequestId = result.lastInsertRowid;

    await addMintJob(mintRequestId, payerAddress, nftTemplateId);

    const waitingJobs = await getWaitingJobs();
    let position = 0;
    for (let i = 0; i < waitingJobs.length; i++) {
      if (waitingJobs[i].data?.payerAddress === payerAddress && waitingJobs[i].data?.mintRequestId === mintRequestId) {
        position = i + 1;
        break;
      }
    }
    const queuePosition = position > 0 ? position : waitingJobs.length + 1;

    res.status(201).json({
      mintRequestId,
      queuePosition,
    });
  } catch (err) {
    console.error('Mint request error:', err);
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

export default router;
