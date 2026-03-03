const ticketWaitStats = {
  waitingWorkers: 0,
  waitEvents: 0,
  totalWaitMs: 0,
  maxWaitMs: 0,
  lastWaitMs: 0,
  lastWaitAt: null,
};

export function markTicketWaitStart() {
  ticketWaitStats.waitingWorkers += 1;
}

export function markTicketWaitEnd(waitedMs) {
  ticketWaitStats.waitingWorkers = Math.max(0, ticketWaitStats.waitingWorkers - 1);
  if (waitedMs > 0) {
    ticketWaitStats.waitEvents += 1;
    ticketWaitStats.totalWaitMs += waitedMs;
    ticketWaitStats.maxWaitMs = Math.max(ticketWaitStats.maxWaitMs, waitedMs);
    ticketWaitStats.lastWaitMs = waitedMs;
    ticketWaitStats.lastWaitAt = new Date().toISOString();
  }
}

export function getTicketWaitStats() {
  const avgWaitMs = ticketWaitStats.waitEvents > 0
    ? Math.round(ticketWaitStats.totalWaitMs / ticketWaitStats.waitEvents)
    : 0;
  return {
    waitingWorkers: ticketWaitStats.waitingWorkers,
    waitEvents: ticketWaitStats.waitEvents,
    avgWaitMs,
    maxWaitMs: ticketWaitStats.maxWaitMs,
    lastWaitMs: ticketWaitStats.lastWaitMs,
    lastWaitAt: ticketWaitStats.lastWaitAt,
  };
}
