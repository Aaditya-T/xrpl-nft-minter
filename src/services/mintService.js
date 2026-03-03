import * as xrpl from 'xrpl';
import { getXrplClient } from '../lib/xrplClient.js';
import { config } from '../config.js';

const RIPPLE_EPOCH_OFFSET = 946684800; // Jan 1, 2000 00:00:00 UTC (Unix seconds)

const SUBMIT_VERIFY_WAIT_MS = config.tx?.verifyInitialWaitMs || 3000;
const SUBMIT_VERIFY_POLL_MS = config.tx?.verifyPollMs || 3000;
const SUBMIT_VERIFY_MAX_POLL = config.tx?.verifyMaxPoll || 200;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableTxLookupError(err) {
  const code = String(err?.data?.error || '');
  const msg = String(err?.message || err || '');
  return (
    code === 'txnNotFound' ||
    msg.includes('txnNotFound') ||
    msg.includes('not found') ||
    msg.includes('Unknown transaction')
  );
}

/**
 * Submit signed tx blob with client.submit(), wait, then verify validated via tx command.
 * Avoids submitAndWait blocking under load. Returns the validated tx result (hash, meta, etc.).
 */
export async function submitAndVerify(client, signed) {
  const txHash = signed.hash ?? xrpl.hashes.hashSignedTx(signed.tx_blob);
  const response = await client.submit(signed.tx_blob);
  const r = response?.result;
  const engineResult = String(r?.engine_result || '');
  if (
    engineResult.startsWith('tem') ||
    engineResult.startsWith('tef') ||
    engineResult.startsWith('tel') ||
    engineResult.startsWith('tec')
  ) {
    throw new Error(r.engine_result_message || r.engine_result || 'Transaction rejected');
  }
  if (!r?.accepted && !engineResult.startsWith('tes') && !engineResult.startsWith('ter')) {
    throw new Error(r?.engine_result_message || r?.engine_result || 'Transaction not accepted');
  }
  await sleep(SUBMIT_VERIFY_WAIT_MS);
  for (let i = 0; i < SUBMIT_VERIFY_MAX_POLL; i++) {
    try {
      const txResponse = await client.request({ command: 'tx', transaction: txHash });
      if (txResponse?.result?.validated) {
        const txResult = txResponse.result.meta?.TransactionResult;
        if (txResult && txResult !== 'tesSUCCESS') {
          throw new Error(`Transaction ${txHash} validated with ${txResult}`);
        }
        return txResponse.result;
      }
    } catch (err) {
      // While queued / propagating, tx lookup can temporarily miss; keep polling.
      if (!isRetryableTxLookupError(err)) {
        throw err;
      }
    }
    await sleep(SUBMIT_VERIFY_POLL_MS);
  }
  throw new Error(
    `Transaction ${txHash} not validated within ${SUBMIT_VERIFY_WAIT_MS + SUBMIT_VERIFY_MAX_POLL * SUBMIT_VERIFY_POLL_MS}ms` +
    (engineResult ? ` (submit=${engineResult})` : '')
  );
}

export function getWallet() {
  const secret = config.xrpl.minterWalletSecret;
  if (!secret) throw new Error('MINTER_WALLET_SECRET is required');
  return xrpl.Wallet.fromSeed(secret);
}

/** Returns Expiration field: seconds since Ripple Epoch for (now + OFFER_EXPIRATION_MINUTES) */
export function getExpirationSeconds() {
  const unixSeconds = Math.floor(Date.now() / 1000) + config.offer.expirationMinutes * 60;
  return unixSeconds - RIPPLE_EPOCH_OFFSET;
}

export async function getAccountSequence() {
  const client = await getXrplClient();
  const wallet = getWallet();
  const response = await client.request({
    command: 'account_info',
    account: wallet.classicAddress,
    ledger_index: 'validated',
  });
  return response.result.account_data.Sequence;
}

export async function mintNft({ template, payerAddress, ticketSequence }) {
  const client = await getXrplClient();
  const wallet = getWallet();
  const expiration = getExpirationSeconds();
  const useTicket = ticketSequence != null && Number.isInteger(ticketSequence);

  const tx = {
    TransactionType: 'NFTokenMint',
    Account: wallet.classicAddress,
    URI: xrpl.convertStringToHex(template.uri),
    NFTokenTaxon: template.nftoken_taxon,
    TransferFee: template.transfer_fee,
    Flags: template.flags,
    Destination: payerAddress,
    Amount: template.minting_fee_drops,
    Expiration: expiration,
  };

  if (useTicket) {
    tx.TicketSequence = ticketSequence;
    // XRPL requires Sequence=0 for ticketed transactions.
    tx.Sequence = 0;
  } else {
    tx.Sequence = await getAccountSequence();
  }

  // Only add Issuer when minting on behalf of another account (authorized minter).
  // xrpl-js rejects: (1) Issuer === Account, (2) invalid address format.
  const isDifferentIssuer =
    template.issuer_address &&
    template.issuer_address !== wallet.classicAddress &&
    template.issuer_address.startsWith('r') &&
    template.issuer_address.length >= 25;
  if (isDifferentIssuer) {
    tx.Issuer = template.issuer_address;
  }

  let prepared = await client.autofill(tx);
  if (useTicket) {
    prepared.Sequence = 0;
  }
  if (config.ticket?.enabled && config.ticket?.lastLedgerSequenceOffset) {
    const currentLedger = await client.getLedgerIndex();
    prepared = { ...prepared, LastLedgerSequence: currentLedger + config.ticket.lastLedgerSequenceOffset };
  }
  const signed = wallet.sign(prepared);
  const result = await submitAndVerify(client, signed);

  const nftId = xrpl.getNFTokenID(result.meta);
  const nftOfferId = extractOfferIdFromMeta(result.meta);

  return {
    txHash: result.hash,
    nftId,
    nftOfferId,
  };
}

function extractOfferIdFromMeta(meta) {
  const affectedNodes = meta?.AffectedNodes || [];
  for (const node of affectedNodes) {
    const created = node.CreatedNode;
    if (created && created.LedgerEntryType === 'NFTokenOffer') {
      return created.LedgerIndex;
    }
  }
  return null;
}

export async function cancelOffer(nftOfferId) {
  const client = await getXrplClient();
  const wallet = getWallet();
  const sequence = await getAccountSequence();

  const tx = {
    TransactionType: 'NFTokenCancelOffer',
    Account: wallet.classicAddress,
    NFTokenOffers: [nftOfferId],
    Sequence: sequence,
  };

  const prepared = await client.autofill(tx);
  const signed = wallet.sign(prepared);
  const result = await submitAndVerify(client, signed);
  return result.hash;
}

export async function burnNft(nftId) {
  const client = await getXrplClient();
  const wallet = getWallet();
  const sequence = await getAccountSequence();

  const tx = {
    TransactionType: 'NFTokenBurn',
    Account: wallet.classicAddress,
    NFTokenID: nftId,
    Sequence: sequence,
  };

  const prepared = await client.autofill(tx);
  const signed = wallet.sign(prepared);
  const result = await submitAndVerify(client, signed);
  return result.hash;
}
