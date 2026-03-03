import 'dotenv/config';
import { getDb } from '../src/db/client.js';
import { config } from '../src/config.js';

const issuer = config.xrpl.marketplaceAddress || 'rYourMarketplaceAddressHere';

const templates = [
  {
    issuer_address: issuer,
    uri: 'https://orange-hidden-beetle-380.mypinata.cloud/ipfs/bafkreidq3rordwuuc6ba65zs4j5rpu67ngcgg4lavcpqogrx37dwh6cgce',
    nftoken_taxon: 0,
    transfer_fee: 5000,
    flags: 8,
    minting_fee_drops: '10000000',
    collection_id: null,
  },
  {
    issuer_address: issuer,
    uri: 'https://ipfs.xrp.cafe/ipfs/bafybeiejrblyg5g3am5qud2y77el7fa2534hbisikatt3dc3ybly5zupdq/Pea%20$44.json',
    nftoken_taxon: 1,
    transfer_fee: 0,
    flags: 8,
    minting_fee_drops: '5000000',
    collection_id: null,
  },
  {
    issuer_address: issuer,
    uri: 'https://orange-hidden-beetle-380.mypinata.cloud/ipfs/bafkreihygcuirafjkfc6sipigykdydmtlnntmfve7v3x5tnsmk4wlrc34u',
    nftoken_taxon: 0,
    transfer_fee: 5000,
    flags: 8,
    minting_fee_drops: '10000000',
    collection_id: null,
  },
  {
    issuer_address: issuer,
    uri: 'https://ipfs.xrp.cafe/ipfs/bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi',
    nftoken_taxon: 2,
    transfer_fee: 2500,
    flags: 8,
    minting_fee_drops: '7500000',
    collection_id: null,
  },
  {
    issuer_address: issuer,
    uri: 'https://orange-hidden-beetle-380.mypinata.cloud/ipfs/bafkreicf2h6g4h5h5h5h5h5h5h5h5h5h5h5h5h5h5h5h5h5h5h5h5h5',
    nftoken_taxon: 1,
    transfer_fee: 0,
    flags: 8,
    minting_fee_drops: '5000000',
    collection_id: null,
  },
];

function seed() {
  const db = getDb();

  const insert = db.prepare(`
    INSERT INTO nft_templates (issuer_address, uri, nftoken_taxon, transfer_fee, flags, minting_fee_drops, collection_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  for (const t of templates) {
    insert.run(
      t.issuer_address,
      t.uri,
      t.nftoken_taxon,
      t.transfer_fee,
      t.flags,
      t.minting_fee_drops,
      t.collection_id
    );
  }

  console.log(`Seeded ${templates.length} NFT templates`);
}

seed();
