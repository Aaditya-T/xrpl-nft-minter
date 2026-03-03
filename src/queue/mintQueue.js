import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { config } from '../config.js';
import { processMintJob } from './processor.js';
import { processExpirationJob } from './expirationProcessor.js';

const connection = new IORedis(config.redis.url, { maxRetriesPerRequest: null });

const jobAttempts = config.queue.jobAttempts;

export const mintQueue = new Queue('nft-mint-queue', {
  connection,
  defaultJobOptions: {
    attempts: jobAttempts,
    backoff: jobAttempts > 1 ? { type: 'exponential', delay: 5000 } : undefined,
  },
});

export function createWorker() {
  const concurrency = config.ticket.enabled
    ? Math.max(1, Math.min(config.ticket.workerConcurrency, config.ticket.poolMax))
    : 1;
  return new Worker(
    'nft-mint-queue',
    async (job) => {
      if (job.name === 'expiration') {
        return processExpirationJob(job);
      }
      return processMintJob(job);
    },
    {
      connection,
      concurrency,
    }
  );
}

export async function addMintJob(mintRequestId, payerAddress, nftTemplateId) {
  return mintQueue.add(
    'mint',
    { mintRequestId, payerAddress, nftTemplateId },
    { attempts: jobAttempts, backoff: jobAttempts > 1 ? { type: 'exponential', delay: 5000 } : undefined }
  );
}

export async function addExpirationJob(mintRequestId, nftOfferId, nftId) {
  return mintQueue.add(
    'expiration',
    { mintRequestId, nftOfferId, nftId },
    { attempts: jobAttempts, backoff: jobAttempts > 1 ? { type: 'exponential', delay: 5000 } : undefined }
  );
}

export async function getWaitingJobs() {
  return mintQueue.getWaiting();
}

export async function getJobCounts() {
  return mintQueue.getJobCounts();
}

export async function getActive(start = 0, end = 4) {
  return mintQueue.getActive(start, end);
}

/** Returns job counts plus active jobs for dashboard. Use activeCount for total in progress; active is a sample for the list. */
export async function getQueueStats() {
  const [counts, activeJobs] = await Promise.all([
    mintQueue.getJobCounts(),
    mintQueue.getActive(0, 9),
  ]);
  const active = activeJobs.map((job) => ({
    mintRequestId: job.data?.mintRequestId,
    payerAddress: job.data?.payerAddress,
    nftTemplateId: job.data?.nftTemplateId,
  }));
  return { ...counts, activeCount: counts.active ?? 0, active };
}
