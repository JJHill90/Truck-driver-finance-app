/**
 * Bound how long POST /receipts/scan may hold the HTTP response.
 * The scan promise keeps running. A late result updates the receipt
 * saved at the deadline instead of inserting another row.
 */
const SCAN_RESPONSE_BUDGET_MS = 25000;

function runWithinScanBudget(work, options = {}) {
  const budgetMs = Number(options.budgetMs) > 0 ? Number(options.budgetMs) : SCAN_RESPONSE_BUDGET_MS;
  let settled = false;
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        const receiptId = options.onTimeout ? options.onTimeout() : null;
        resolve({ timedOut: true, receiptId });
      } catch (err) {
        resolve({ timedOut: true, error: err });
      }
    }, budgetMs);
  });
  const done = Promise.resolve()
    .then(() => work())
    .then((value) => {
      if (settled) {
        if (typeof options.onLate === "function") options.onLate(value);
        return { timedOut: true, late: true, value };
      }
      settled = true;
      clearTimeout(timer);
      return { timedOut: false, value };
    })
    .catch((err) => {
      if (settled) {
        if (typeof options.onLateError === "function") options.onLateError(err);
        return { timedOut: true, late: true, error: err };
      }
      settled = true;
      clearTimeout(timer);
      throw err;
    });
  done.finally(() => {
    clearTimeout(timer);
    if (typeof options.onWorkDone === "function") options.onWorkDone();
  });
  return Promise.race([done, timeout]);
}

module.exports = { SCAN_RESPONSE_BUDGET_MS, runWithinScanBudget };
