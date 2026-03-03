/**
 * Load-test timing: starts when a load test run is started (Run load test),
 * ends when all enqueued NFTs have finished (minted or failed).
 */

let state = {
  running: false,
  startTime: null,
  endTime: null,
  totalExpected: 0,
};

/**
 * Start timing for a new load-test run.
 * @param {number} totalExpected - Total number of mint jobs enqueued for this run.
 */
export function startRun(totalExpected) {
  state = {
    running: true,
    startTime: Date.now(),
    endTime: null,
    totalExpected: Number(totalExpected) || 0,
  };
}

/**
 * Update status from current completed/failed counts. If (completed + failed) >= totalExpected,
 * marks the run as finished and sets endTime.
 * @param {number} completed - Count of mint_requests with status 'minted'.
 * @param {number} failed - Count of mint_requests with status 'failed'.
 * @returns {object} { running, startTime, endTime, totalExpected, durationMs }
 */
export function getStatus(completed, failed) {
  const completedCount = Number(completed) || 0;
  const failedCount = Number(failed) || 0;
  const totalFinished = completedCount + failedCount;

  if (state.running && state.totalExpected > 0 && totalFinished >= state.totalExpected) {
    state.endTime = state.endTime ?? Date.now();
    state.running = false;
  }

  const endTime = state.endTime ?? (state.running ? null : state.endTime);
  const durationMs =
    state.startTime != null && endTime != null ? endTime - state.startTime : null;

  return {
    running: state.running,
    startTime: state.startTime,
    endTime: endTime ?? undefined,
    totalExpected: state.totalExpected,
    durationMs: durationMs != null ? durationMs : undefined,
  };
}

/**
 * Clear timing state (e.g. when test data is reset).
 */
export function reset() {
  state = {
    running: false,
    startTime: null,
    endTime: null,
    totalExpected: 0,
  };
}
