import { Client } from 'xrpl';
import { config } from '../config.js';

let client = null;

export async function getXrplClient() {
  if (!client) {
    client = new Client(config.xrpl.nodeUrl);
    await client.connect();
  }
  return client;
}

export async function disconnectXrpl() {
  if (client) {
    await client.disconnect();
    client = null;
  }
}
