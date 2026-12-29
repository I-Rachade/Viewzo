"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, campaignsApi, CampaignView, UserView } from "@/lib/api";
import { blankForm, canKeep, draftInput, Form, formOf } from "./form";

const PAUSE_MS = 900;
const RETRY_MS = 6000;

export type SaveState =
  | { is: "new" | "saving" | "saved" | "waiting" }
  | { is: "refused"; why: string };

/** Where the form comes from: a campaign, one to make again, or nothing. */
export interface Source {
  id: string | null;
  copyOf: string | null;
  model: string | null;
}

const keyOf = (s: Source) =>
  s.id ? s.id : s.copyOf ? `copy:${s.copyOf}` : `new:${s.model ?? ""}`;

/**
 * The campaign being written, saved by itself a moment after each change.
 * [onSaved] gets its id the first time.
 */
export function useDraft(
  user: UserView | null | undefined,
  source: Source,
  onSaved: (c: CampaignView) => void,
) {
  const [form, setForm] = useState<Form | null>(null);
  const [campaign, setCampaign] = useState<CampaignView | null>(null);
  const [state, setState] = useState<SaveState>({ is: "new" });
  const [error, setError] = useState<string | null>(null);
  // The same, for the saves under way.
  const now = useRef<{
    key: string | null;
    form: Form | null;
    kept: Form | null;
    campaign: CampaignView | null;
  }>({ key: null, form: null, kept: null, campaign: null });
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const saved = useRef(onSaved);
  useEffect(() => {
    saved.current = onSaved;
  });

  const { id, copyOf, model } = source;
  useEffect(() => {
    if (!user) return;
    const key = keyOf({ id, copyOf, model });
    // The page stays alive when it is left: only another campaign loads again.
    if (now.current.key === key) return;
    now.current = { key, form: null, kept: null, campaign: null };
    const load = async () => {
      if (id) return campaignsApi.get(id);
      return copyOf ? campaignsApi.copy(copyOf) : null;
    };
    load().then(
      (c) => {
        if (now.current.key !== key) return;
        const f = c ? formOf(c) : blankForm(user.country, model);
        now.current = {
          key: c ? c.id : key,
          form: f,
          kept: f,
          campaign: c,
        };
        setForm(f);
        setCampaign(c);
        setError(null);
        setState({ is: c ? "saved" : "new" });
        if (c && copyOf) saved.current(c);
      },
      (e) => {
        if (now.current.key === key) {
          now.current.key = null;
          setError((e as Error).message);
        }
      },
    );
  }, [user, id, copyOf, model]);

  const set = useCallback((change: Partial<Form> | ((f: Form) => Partial<Form>)) => {
    const f = now.current.form;
    // An upload that ends after another campaign was opened.
    if (!f) return;
    const next = { ...f, ...(typeof change === "function" ? change(f) : change) };
    now.current.form = next;
    setForm(next);
  }, []);

  /** Saves what is typed; gives the campaign back as the API keeps it. */
  const flush = useCallback(() => {
    const run = async () => {
      const it = now.current;
      const f = it.form;
      if (!f) throw new Error("Rien à enregistrer");
      if (f === it.kept && it.campaign) return it.campaign;
      if (!canKeep(f)) throw new Error("Choisis les dates, le pays et le budget");
      setState({ is: "saving" });
      try {
        const c = it.campaign
          ? await campaignsApi.update(it.campaign.id, draftInput(f))
          : await campaignsApi.create(draftInput(f));
        const first = !it.campaign;
        it.campaign = c;
        it.kept = f;
        it.key = c.id;
        setCampaign(c);
        setState({ is: "saved" });
        if (first) saved.current(c);
        return c;
      } catch (e) {
        // No answer at all: the line is down, it tries again by itself.
        const down = !(e instanceof ApiError) || !e.status || e.status >= 500;
        setState(
          down ? { is: "waiting" } : { is: "refused", why: (e as Error).message },
        );
        throw e;
      }
    };
    const result = queue.current.then(run, run);
    queue.current = result.catch(() => {});
    return result;
  }, []);

  useEffect(() => {
    if (!form || form === now.current.kept || !canKeep(form)) return;
    const timer = setTimeout(() => void flush().catch(() => {}), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [form, flush]);

  useEffect(() => {
    if (state.is !== "waiting") return;
    const again = () => void flush().catch(() => {});
    const timer = setInterval(again, RETRY_MS);
    window.addEventListener("online", again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", again);
    };
  }, [state, flush]);

  // Closing the tab in the second before a save.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      const { form: f, kept } = now.current;
      if (f && f !== kept) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const isDirty = useCallback(
    () => now.current.form !== now.current.kept,
    [],
  );
  return { form, set, campaign, setCampaign, state, error, flush, isDirty };
}
