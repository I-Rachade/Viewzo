"use client";

import { useCallback, useEffect, useState } from "react";

/** Loads a list of the back-office and runs actions on it, reloading after. */
export function useQueue<T>(load: () => Promise<T[]>, onChange?: () => void) {
  const [state, setState] = useState<{
    load: typeof load;
    items: T[] | null;
  }>({ load, items: null });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(
    () =>
      load().then(
        (items) => setState({ load, items }),
        (e) => setError((e as Error).message),
      ),
    [load],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  /** True once done; the error stays on the page otherwise. */
  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await reload();
      onChange?.();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  // A list asked with another filter is not this one.
  const items = state.load === load ? state.items : null;
  return { items, error, busy, act, reload };
}
