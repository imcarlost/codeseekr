import { useCallback, useEffect, useRef, useState } from "react";

export interface AsyncState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  /**
   * Wall-clock ms of the last successful fetch. Includes any server-side queue
   * wait (searches are serialized), which is honest for a local tool.
   */
  elapsedMs: number | null;
}

/**
 * Run an async function and track its state, aborting the in-flight request
 * when the inputs change or the component unmounts. Every view here is
 * "fetch on input change", and a stale response overwriting a fresh one is the
 * one bug that shape reliably produces.
 */
export function useAsync<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  deps: unknown[],
  opts: { skip?: boolean } = {},
): AsyncState<T> & { reload: () => void } {
  const [state, setState] = useState<AsyncState<T>>({ data: null, error: null, loading: !opts.skip, elapsedMs: null });
  const [nonce, setNonce] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  const skip = opts.skip ?? false;

  useEffect(() => {
    if (skip) {
      setState({ data: null, error: null, loading: false, elapsedMs: null });
      return;
    }
    const ctrl = new AbortController();
    const started = performance.now();
    setState((s) => ({ ...s, loading: true, error: null }));
    fnRef.current(ctrl.signal).then(
      (data) => {
        if (!ctrl.signal.aborted)
          setState({ data, error: null, loading: false, elapsedMs: Math.round(performance.now() - started) });
      },
      (err: unknown) => {
        if (ctrl.signal.aborted || (err as Error).name === "AbortError") return;
        setState({ data: null, error: (err as Error).message, loading: false, elapsedMs: null });
      },
    );
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, skip, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}

/** Debounce a fast-changing value (a text input) before it drives a fetch. */
export function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return debounced;
}
