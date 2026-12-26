import { useCallback, useEffect, useRef } from 'react';
import { mergeFirstPage, reloadUntilChanged } from './browseReload';

/**
 * S7-03: reloads a browse list after an approved write without "Loading…", so the scroll position and an open row stay.
 * `view` is `{ phase, [field], nextBefore }`. Returns `[reloadQuietly, stop]`.
 */
export function useQuietReload({ view, setView, field, load, keyOf, timeOf, onError }) {
  const viewRef = useRef(view);
  const stopRef = useRef(null);
  useEffect(() => {
    viewRef.current = view;
  });
  const stop = useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
  }, []);
  useEffect(() => stop, [stop]);

  const reloadQuietly = () => {
    stop();
    const shown = () => ({ items: viewRef.current[field], nextBefore: viewRef.current.nextBefore });
    const before = JSON.stringify(shown().items);
    const browser = typeof window === 'undefined' ? null : window; // without a browser: one read, no timers
    stopRef.current = reloadUntilChanged({
      load,
      setTimer: browser && ((fn, ms) => browser.setTimeout(fn, ms)),
      clearTimer: browser && ((id) => browser.clearTimeout(id)),
      onPage: (page) => {
        const pageItems = { items: page[field], next_before: page.next_before };
        const changed = JSON.stringify(mergeFirstPage(shown(), pageItems, keyOf, timeOf).items) !== before;
        setView((current) => {
          const merged = mergeFirstPage(
            { items: current[field], nextBefore: current.nextBefore }, pageItems, keyOf, timeOf,
          );
          return { phase: 'ready', [field]: merged.items, nextBefore: merged.nextBefore };
        });
        return changed;
      },
      onError,
    });
  };
  return [reloadQuietly, stop];
}
