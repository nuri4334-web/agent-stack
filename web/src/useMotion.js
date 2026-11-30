import { useEffect, useRef, useState } from 'react';

function prefersReducedMotion() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** Counts from 0 up to `target` once (about 900 ms). Shows the number at once with reduced motion or SSR. */
export function useCountUp(target, duration = 900) {
  const end = Number.isFinite(Number(target)) ? Number(target) : 0;
  const [value, setValue] = useState(() =>
    typeof window === 'undefined' || prefersReducedMotion() ? end : 0,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || prefersReducedMotion() || end === 0) {
      const id = requestAnimationFrame(() => setValue(end));
      return () => cancelAnimationFrame(id);
    }
    let frame;
    const start = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - t) ** 3;
      setValue(Math.round(end * eased));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [end, duration]);
  return value;
}

/**
 * Loads one admin resource. `key` changes (refresh, page opened) start a new load.
 * status: 'idle' | 'loading' | 'refreshing' | 'ok' | 'unavailable' (endpoint not in the server yet) | 'error'
 */
export function useAdminResource(
  loader,
  { enabled, reloadKey, onUnauthorized, resetOnKeyChange = false },
) {
  const loaderRef = useRef(loader);
  const unauthorizedRef = useRef(onUnauthorized);
  useEffect(() => {
    loaderRef.current = loader;
    unauthorizedRef.current = onUnauthorized;
  });

  const key = enabled ? reloadKey : null;
  const [result, setResult] = useState({ key: null, status: 'idle', data: null, error: null });

  useEffect(() => {
    if (key === null) return undefined;
    let cancelled = false;
    loaderRef.current().then(
      (data) => {
        if (!cancelled) setResult({ key, status: 'ok', data, error: null });
      },
      (err) => {
        if (cancelled) return;
        if (err?.status === 401) {
          unauthorizedRef.current?.();
          return;
        }
        setResult({
          key,
          status: err?.code === 'NOT_AVAILABLE' ? 'unavailable' : 'error',
          data: null,
          error: err,
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [key]);

  if (key === null) return { status: 'idle', data: null, error: null };
  if (result.key !== key) {
    if (resetOnKeyChange || !result.data) {
      return { status: 'loading', data: null, error: null };
    }
    return { status: 'refreshing', data: result.data, error: null };
  }
  return result;
}
