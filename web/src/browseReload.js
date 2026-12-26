// S7-03: after an approved write the Slack and Jira tabs read their list again a few times, until it changes (the
// server syncs in the background). Pure helpers: no React, no DOM; the timers are given by the caller.

/** Waits between the further reads (after the first one, which is at once). */
export const RELOAD_DELAYS_MS = [1500, 5000, 12000, 25000];

/**
 * The newest page put in front of what is already shown: older pages the person loaded stay. `current` and the result
 * are `{ items, nextBefore }`, `page` is `{ items, next_before }`; `keyOf` names a row, `timeOf` orders it.
 */
export function mergeFirstPage(current, page, keyOf, timeOf) {
  const fresh = page.items;
  const known = new Set(fresh.map(keyOf));
  const oldest = fresh.length > 0 ? timeOf(fresh[fresh.length - 1]) : null;
  const older = oldest === null ? [] : current.items.filter((item) => !known.has(keyOf(item)) && timeOf(item) <= oldest);
  return {
    items: [...fresh, ...older],
    nextBefore: older.length > 0 ? current.nextBefore : page.next_before,
  };
}

/**
 * Calls `load` at once and then after each delay, one request at a time, until `onPage(page)` or `onError(error)`
 * returns true or the delays are used up. Returns a function that stops it (an answer still on the way is ignored).
 */
export function reloadUntilChanged({ load, onPage, onError, delays = RELOAD_DELAYS_MS, setTimer, clearTimer }) {
  let stopped = false;
  let timer = null;
  let step = 0;
  const next = () => {
    if (stopped || !setTimer || step >= delays.length) return;
    timer = setTimer(run, delays[step]);
    step += 1;
  };
  const run = () => {
    load().then(
      (page) => {
        if (!stopped && !onPage(page)) next();
      },
      (error) => {
        if (!stopped && !onError?.(error)) next();
      },
    );
  };
  run();
  return () => {
    stopped = true;
    if (timer !== null) clearTimer?.(timer);
  };
}
