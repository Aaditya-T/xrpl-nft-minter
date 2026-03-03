-- Collections (optional grouping)
CREATE TABLE IF NOT EXISTS collections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  issuer_address TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);

-- NFT templates (pre-recorded metadata)
CREATE TABLE IF NOT EXISTS nft_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issuer_address TEXT NOT NULL,
  uri TEXT NOT NULL,
  nftoken_taxon INTEGER NOT NULL DEFAULT 0,
  transfer_fee INTEGER NOT NULL DEFAULT 0,
  flags INTEGER NOT NULL DEFAULT 8,
  minting_fee_drops TEXT NOT NULL,
  collection_id INTEGER REFERENCES collections(id),
  created_at TEXT DEFAULT (datetime('now'))
);

-- Mint requests
CREATE TABLE IF NOT EXISTS mint_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payer_address TEXT NOT NULL,
  nft_template_id INTEGER NOT NULL REFERENCES nft_templates(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'minted', 'expiring', 'failed', 'expired')),
  mint_tx_hash TEXT,
  nft_offer_id TEXT,
  nft_id TEXT,
  expires_at TEXT,
  error_message TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_mint_requests_status ON mint_requests(status);
CREATE INDEX IF NOT EXISTS idx_mint_requests_expires_at ON mint_requests(expires_at);
CREATE INDEX IF NOT EXISTS idx_mint_requests_payer ON mint_requests(payer_address);
