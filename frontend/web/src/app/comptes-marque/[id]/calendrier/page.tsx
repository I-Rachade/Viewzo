"use client";

import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { NETWORK_LABELS } from "@/lib/api";
import {
  brandQueueApi,
  CalendarPost,
  isModuleOff,
  isoDay,
  POST_LABELS,
  POST_TONE,
  ScheduleResult,
  shiftDay,
  weekdayOf,
  WEEKDAYS,
  weekStart,
  windowLabel,
} from "@/lib/brand-publish";
import { plural } from "@/lib/format";
import { useRequireUser } from "../../../_shell/session";
import { Modal } from "../../../_ui/modal";
import { Tabs } from "../../../_ui/tabs";
import { LoadingCard } from "../../../loading-card";
import { BrandNav, OFF, Unavailable } from "../brand-nav";

const SLOTS = [8, 11, 14, 17, 20];
const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

export default function CalendarPage() {
  return (
    <Suspense fallback={<LoadingCard />}>
      <Calendar />
    </Suspense>
  );
}

// Step 63: the posts to come and those done, by week or by month, inspired by
// Postiz. Steps 64 and 65: "Planifier" spreads the validated contents.
function Calendar() {
  const user = useRequireUser();
  const { id: orderId } = useParams<{ id: string }>();
  const query = useSearchParams();
  const chosenAccounts = query.get("comptes")?.split(",").filter(Boolean);
  const [view, setView] = useState<"week" | "month">("week");
  const [anchor, setAnchor] = useState(isoDay(new Date()));
  const [posts, setPosts] = useState<CalendarPost[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<CalendarPost | null>(null);
  const [planning, setPlanning] = useState(!!chosenAccounts);
  const [filter, setFilter] = useState({ network: "", city: "", account: "", content: "" });

  const range = useMemo(() => {
    if (view === "week") {
      const from = weekStart(anchor);
      return { from, to: shiftDay(from, 6) };
    }
    const [y, m] = anchor.split("-").map(Number);
    const first = isoDay(new Date(y, m - 1, 1));
    const from = weekStart(first);
    const last = isoDay(new Date(y, m, 0));
    return { from, to: shiftDay(weekStart(last), 6) };
  }, [view, anchor]);

  const load = useCallback(
    () =>
      brandQueueApi
        .calendar(orderId, range.from, range.to)
        .then(setPosts, (e) => setError(isModuleOff(e) ? OFF : (e as Error).message)),
    [orderId, range],
  );
  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  if (error) return <Unavailable message={error} />;

  const all = posts ?? [];
  const shown = all.filter(
    (p) =>
      (!filter.network || p.account.network === filter.network) &&
      (!filter.city || (p.account.city ?? p.account.country) === filter.city) &&
      (!filter.account || p.account.id === filter.account) &&
      (!filter.content || p.content?.id === filter.content),
  );
  const options = (pick: (p: CalendarPost) => [string, string] | null) =>
    [...new Map(all.flatMap((p) => (pick(p) ? [pick(p)!] : []))).entries()];
  const days: string[] = [];
  for (let d = range.from; d <= range.to; d = shiftDay(d, 1)) days.push(d);
  const [y, m] = anchor.split("-").map(Number);
  const title = view === "week" ? `Semaine du ${Number(range.from.slice(8))} ${MONTHS[Number(range.from.slice(5, 7)) - 1]}` : `${MONTHS[m - 1]} ${y}`;
  const step = (n: number) => setAnchor(view === "week" ? shiftDay(anchor, 7 * n) : isoDay(new Date(y, m - 1 + n, 1)));

  return (
    <div className="page">
      <BrandNav orderId={orderId} title="Calendrier" hint={posts ? plural(shown.length, "publication") + " sur la période" : undefined}>
        <button type="button" className="button coral small" onClick={() => setPlanning(true)}>
          Planifier
        </button>
      </BrandNav>

      <div className="bar-row">
        <Tabs
          label="Vue"
          value={view}
          onChange={setView}
          tabs={[
            { key: "week", label: "Semaine" },
            { key: "month", label: "Mois" },
          ]}
        />
        <div className="cal-nav">
          <button type="button" className="button secondary small" onClick={() => step(-1)} aria-label="Avant">
            ‹
          </button>
          <strong>{title}</strong>
          <button type="button" className="button secondary small" onClick={() => step(1)} aria-label="Après">
            ›
          </button>
          <button type="button" className="link" onClick={() => setAnchor(isoDay(new Date()))}>
            Aujourd’hui
          </button>
        </div>
      </div>

      <div className="filters cal-filters">
        <Select label="Réseau" value={filter.network} onChange={(v) => setFilter({ ...filter, network: v })} options={options((p) => [p.account.network, NETWORK_LABELS[p.account.network]])} />
        <Select label="Ville" value={filter.city} onChange={(v) => setFilter({ ...filter, city: v })} options={options((p) => [p.account.city ?? p.account.country, p.account.city ?? p.account.country])} />
        <Select label="Compte" value={filter.account} onChange={(v) => setFilter({ ...filter, account: v })} options={options((p) => [p.account.id, `@${p.account.handle ?? "…"}`])} />
        <Select label="Contenu" value={filter.content} onChange={(v) => setFilter({ ...filter, content: v })} options={options((p) => (p.content ? [p.content.id, p.content.title] : null))} />
      </div>

      {!posts ? (
        <LoadingCard />
      ) : (
        <section className={`panel cal cal-${view}`}>
          {WEEKDAYS.slice(1).concat(WEEKDAYS[0]).map((w) => (
            <div key={w} className="cal-head">
              {w}
            </div>
          ))}
          {days.map((d) => {
            const today = d === isoDay(new Date());
            const outside = view === "month" && Number(d.slice(5, 7)) !== m;
            const list = shown.filter((p) => p.localDay === d);
            return (
              <div key={d} className={`cal-day${today ? " today" : ""}${outside ? " outside" : ""}`}>
                <span className="cal-date">{Number(d.slice(8))}</span>
                {list.slice(0, view === "month" ? 4 : 30).map((p) => (
                  <button key={p.id} type="button" className={`cal-post ${POST_TONE[p.status]}`} onClick={() => setOpen(p)}>
                    <small>{windowLabel(p.windowStart, p.windowEnd).split(" –")[0]}</small> @{p.account.handle ?? "…"}
                    {view === "week" && <em>{p.content?.title}</em>}
                  </button>
                ))}
                {view === "month" && list.length > 4 && <small className="hint">+{list.length - 4}</small>}
              </div>
            );
          })}
        </section>
      )}

      <p className="hint">
        Les heures sont celles de ton appareil. Chaque compte publie dans les fenêtres de son pays : 8 h, 11 h, 14 h, 17 h, et 20 h si tu l’actives.
        Jamais le même contenu sur deux comptes d’une même ville le même jour.
      </p>

      {open && <PostDetail orderId={orderId} post={open} onClose={() => setOpen(null)} onChanged={() => { setOpen(null); void load(); }} />}
      {planning && (
        <Modal title="Planifier les publications" onClose={() => setPlanning(false)}>
          <Planner orderId={orderId} accountIds={chosenAccounts} onSaved={() => { setPlanning(false); void load(); }} />
        </Modal>
      )}
    </div>
  );
}

function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Tous</option>
        {options.map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
    </label>
  );
}

function PostDetail({ orderId, post, onClose, onChanged }: { orderId: string; post: CalendarPost; onClose: () => void; onChanged: () => void }) {
  const [day, setDay] = useState(post.localDay ?? isoDay(new Date()));
  const [slot, setSlot] = useState(post.windowStart ? new Date(post.windowStart).getHours() : 8);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setFailed(null);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setFailed((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal title={`@${post.account.handle ?? "compte"} · ${NETWORK_LABELS[post.account.network]}`} onClose={onClose}>
      <div className="stack">
        <p>
          <span className={`pill ${POST_TONE[post.status]}`}>{POST_LABELS[post.status]}</span>
          {post.late && post.status === "PUBLISHED" && <span className="pill pending">publiée en retard</span>}
        </p>
        <p>
          <strong>{post.content?.title}</strong>
          {post.variant && ` · ${post.variant.label}`}
        </p>
        <p className="hint">
          {post.account.city ?? post.account.country} · {post.localDay} · fenêtre {windowLabel(post.windowStart, post.windowEnd)}
        </p>
        {post.statusReason && <p className="note">{post.statusReason}</p>}
        {post.url && (
          <p>
            <a className="link" href={post.url} target="_blank" rel="noreferrer">
              Voir la publication
            </a>
            {post.hasScreenshot ? " · capture reçue" : ""}
            {post.replies ? ` · ${plural(post.replies, "réponse")} aux commentaires` : ""}
          </p>
        )}
        {post.status === "QUEUED" && (
          <>
            <div className="fields two">
              <label>
                Jour
                <input type="date" value={day} min={isoDay(new Date())} onChange={(e) => setDay(e.target.value)} />
              </label>
              <label>
                Fenêtre
                <select value={slot} onChange={(e) => setSlot(Number(e.target.value))}>
                  {SLOTS.map((h) => (
                    <option key={h} value={h}>
                      {h} h
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {failed && <p className="error">{failed}</p>}
            <div className="modal-actions">
              <button type="button" className="secondary danger-link" disabled={busy} onClick={() => run(() => brandQueueApi.cancel(orderId, post.id))}>
                Annuler la publication
              </button>
              <button type="button" className="button" disabled={busy} onClick={() => run(() => brandQueueApi.move(orderId, post.id, day, slot))}>
                Déplacer
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function Planner({ orderId, accountIds, onSaved }: { orderId: string; accountIds?: string[]; onSaved: () => void }) {
  const [fromDay, setFromDay] = useState(shiftDay(isoDay(new Date()), 1));
  const [weeks, setWeeks] = useState(2);
  const [perDay, setPerDay] = useState(1);
  const [weekdays, setWeekdays] = useState([1, 2, 3, 4, 5, 6, 0]);
  const [evening, setEvening] = useState(false);
  const [preview, setPreview] = useState<ScheduleResult | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = (save: boolean) => ({
    fromDay,
    days: weeks * 7,
    perDay,
    weekdays: weekdays.length === 7 ? undefined : weekdays,
    evening,
    accountIds,
    preview: !save,
  });
  async function run(save: boolean) {
    setBusy(true);
    setFailed(null);
    try {
      const r = await brandQueueApi.schedule(orderId, input(save));
      if (save) onSaved();
      else setPreview(r);
    } catch (e) {
      setFailed((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const missing = preview?.shortages.reduce((n, s) => n + s.missing, 0) ?? 0;
  return (
    <div className="stack">
      {accountIds && <p className="note">{plural(accountIds.length, "compte choisi")} dans la liste des comptes.</p>}
      <div className="fields two">
        <label>
          À partir du
          <input type="date" value={fromDay} min={isoDay(new Date())} onChange={(e) => { setFromDay(e.target.value); setPreview(null); }} />
        </label>
        <label>
          Pendant
          <select value={weeks} onChange={(e) => { setWeeks(Number(e.target.value)); setPreview(null); }}>
            {[1, 2, 3, 4, 6, 8].map((w) => (
              <option key={w} value={w}>
                {plural(w, "semaine")}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        Publications par jour et par compte
        <select value={perDay} onChange={(e) => { setPerDay(Number(e.target.value)); setPreview(null); }}>
          {[1, 2, 3].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <small className="hint">3 au plus, pour un rythme naturel.</small>
      </label>
      <fieldset className="weekdays">
        <legend>Jours</legend>
        {[1, 2, 3, 4, 5, 6, 0].map((d) => (
          <label key={d} className="check">
            <input
              type="checkbox"
              checked={weekdays.includes(d)}
              onChange={(e) => {
                setWeekdays(e.target.checked ? [...weekdays, d] : weekdays.filter((x) => x !== d));
                setPreview(null);
              }}
            />
            {WEEKDAYS[d]}
          </label>
        ))}
      </fieldset>
      <label className="check">
        <input type="checkbox" checked={evening} onChange={(e) => { setEvening(e.target.checked); setPreview(null); }} />
        Ajouter la fenêtre de 20 h (pic d’audience du soir)
      </label>
      {preview && (
        <p className={missing ? "note pending" : "note paid"}>
          {plural(preview.posts?.length ?? 0, "publication prévue", "publications prévues")}.
          {missing > 0 &&
            ` Il manque ${plural(missing, "contenu validé", "contenus validés")} pour tenir ce rythme sans doublon : ajoute des contenus ou des variantes, ou baisse le rythme.`}
          {preview.posts && preview.posts.length > 0 && ` Premier jour : ${preview.posts[0].localDay}, ${WEEKDAYS[weekdayOf(preview.posts[0].localDay)]}.`}
        </p>
      )}
      {failed && <p className="error">{failed}</p>}
      <div className="modal-actions">
        <button type="button" className="button secondary" disabled={busy || !weekdays.length} onClick={() => run(false)}>
          Voir l’aperçu
        </button>
        <button type="button" className="button coral" disabled={busy || !preview || !preview.posts?.length} onClick={() => run(true)}>
          Mettre en file
        </button>
      </div>
    </div>
  );
}
