"use client";

import Link from "next/link";
import { FormEvent, useEffect, useState } from "react";
import {
  BookableCreator,
  BookingWindow,
  formatFcfa,
  SellerLive,
  SellerProduct,
  sellerMarketApi,
  WEEKDAYS,
} from "@/lib/api";
import { count, dayTime, nearDayTime, plural } from "@/lib/format";
import { liveWhen } from "../marche/live-parts";
import { ShareButton } from "../marche/market-parts";
import { Icon } from "../_shell/icons";
import { useAsk } from "../_ui/ask";
import { Menu } from "../_ui/menu";
import { Modal } from "../_ui/modal";
import { Empty } from "../_ui/parts";
import styles from "./boutique.module.css";

const LIVE_STATUS: Record<string, [string, string]> = {
  ACCEPTED: ["Prévu", ""],
  INVITED: ["Attend sa réponse", "pending"],
  RUNNING: ["En direct", "refused"],
  ENDED: ["Terminé", "neutral"],
  MISSED: ["Non fait", "refused"],
  WITHDRAWN: ["Retiré", "refused"],
  DECLINED: ["Refusé", "refused"],
  CANCELLED: ["Annulé", "refused"],
};
const COMING = ["INVITED", "ACCEPTED", "RUNNING"];

/** Whether a time is less than 24 hours away: a late cancellation. */
function withinADay(iso: string) {
  return new Date(iso).getTime() - Date.now() < 24 * 3600 * 1000;
}

const who = (l: SellerLive) =>
  l.mode === "SELF"
    ? "Ton live"
    : l.mode === "BOOKING"
      ? `Réservé${l.booking?.creator ? ` avec ${l.booking.creator}` : ""}`
      : "Avec des créateurs";

// Lives: the shop's own and the creators it booked, and what each brought in.
export function Lives({
  lives,
  products,
  defaultTiktok,
  onChange,
}: {
  lives: SellerLive[] | "off" | null;
  products: SellerProduct[];
  defaultTiktok: string;
  onChange: () => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<"plan" | "book" | null>(null);
  const { ask, dialog } = useAsk();

  if (lives === "off") {
    return (
      <Empty icon="live" title="La vente en live n’est pas encore ouverte">
        <p>Elle arrive bientôt sur Viewzo.</p>
      </Empty>
    );
  }

  async function act(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
      await onChange();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function cancelBooking(live: SellerLive) {
    const late =
      live.sessions[0]?.status === "ACCEPTED" && withinADay(live.startsAt);
    const yes = await ask({
      title: "Annuler cette réservation ?",
      text: late
        ? "Le live est dans moins de 24 heures : la moitié du prix revient au créateur."
        : "Tu es remboursé en entier.",
      action: "Annuler la réservation",
      danger: true,
    });
    if (yes !== null) await act(() => sellerMarketApi.cancelBooking(live.id));
  }

  const visible = products.filter((p) => p.published && p.active && !p.hiddenAt);
  const done = (created: boolean) => {
    setOpen(null);
    if (created) void onChange();
  };
  const isComing = (l: SellerLive) =>
    l.sessions.some((s) => COMING.includes(s.status)) ||
    // Still open, no creator took it yet.
    ["PENDING_PAYMENT", "PENDING_REVIEW", "ACTIVE"].includes(l.status);
  const groups = [
    { title: "À venir", list: (lives ?? []).filter(isComing) },
    { title: "Déjà faits", list: (lives ?? []).filter((l) => !isComing(l)) },
  ].filter((g) => g.list.length);

  return (
    <div className="split wide-left">
      <div className="col">
        {error && (
          <p className="note refused" role="alert">
            {error}
          </p>
        )}
        {lives === null && <div className="skeleton" />}
        {lives?.length === 0 && (
          <Empty icon="live" title="Aucun live pour l’instant">
            <p>
              Annonce ton live : il apparaît sur le Marché avec tes produits,
              et les acheteurs demandent un rappel.
            </p>
          </Empty>
        )}
        {groups.map((g) => (
          <section key={g.title} className="col">
            <h2 className="group-title">{g.title}</h2>
            {g.list.map((l) => (
              <article key={l.id} className={`panel ${styles.live}`}>
                <header className="panel-head">
                  <div>
                    <h3>{l.title}</h3>
                    <small className="muted">{who(l)}</small>
                  </div>
                  <Menu label={`Autres actions pour ${l.title}`}>
                    <button
                      type="button"
                      onClick={() =>
                        act(() =>
                          sellerMarketApi.setLivePublic(l.id, !l.public),
                        )
                      }
                    >
                      {l.public ? "Cacher du Marché" : "Montrer sur le Marché"}
                    </button>
                    {l.mode === "BOOKING" &&
                      l.status === "ACTIVE" &&
                      ["INVITED", "ACCEPTED"].includes(
                        l.sessions[0]?.status ?? "",
                      ) && (
                        <button
                          type="button"
                          className="danger-link"
                          onClick={() => cancelBooking(l)}
                        >
                          Annuler la réservation
                        </button>
                      )}
                  </Menu>
                </header>
                {l.hiddenAt && (
                  <p className="note refused">
                    Retiré du programme par l’équipe : {l.hiddenReason}
                  </p>
                )}
                {l.booking && (
                  <p className="muted">
                    {[
                      `${formatFcfa(l.booking.price)} bloqués sur ton solde`,
                      l.sessions[0]?.status === "INVITED" &&
                        l.booking.respondBy &&
                        `réponse avant ${nearDayTime(l.booking.respondBy)}`,
                      l.booking.cost > 0 &&
                        `${formatFcfa(l.booking.cost)} payés au créateur`,
                      l.booking.payoutReason,
                      l.statusReason,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                )}
                {l.sessions.map((s) => {
                  const [label, tone] = LIVE_STATUS[s.status] ?? [
                    s.status,
                    "neutral",
                  ];
                  const at = s.startedAt ?? s.scheduledAt;
                  const coming = COMING.includes(s.status);
                  return (
                    <div key={s.id} className={styles.session}>
                      <span className={`pill ${tone}`}>{label}</span>
                      <span>
                        {!at
                          ? "Heure à choisir"
                          : coming && s.status !== "RUNNING"
                            ? liveWhen(at)
                            : dayTime(at)}{" "}
                        ·{" "}
                        <a href={s.tiktokUrl} target="_blank" rel="noreferrer">
                          @{s.tiktokUsername}
                        </a>
                      </span>
                      <small className="muted">
                        {s.status === "ACCEPTED" || s.status === "INVITED"
                          ? s.reminders > 0 &&
                            `${plural(s.reminders, "personne")} ${s.reminders > 1 ? "veulent" : "veut"} un rappel`
                          : `${plural(s.orders, "commande")} (${formatFcfa(s.ordersTotal)}) · ${plural(s.leads, "acheteur")} en commentaire`}
                      </small>
                      {l.public && !l.hiddenAt && s.status === "ACCEPTED" && (
                        <ShareButton
                          className="link"
                          title={l.title}
                          path={`/marche/lives/${s.id}`}
                        >
                          Partager l’annonce
                        </ShareButton>
                      )}
                    </div>
                  );
                })}
                <div className="actions">
                  <Link
                    className="button secondary small"
                    href={`/live/${l.id}`}
                  >
                    {isComing(l) ? "Ouvrir le live" : "Voir les acheteurs"}
                  </Link>
                </div>
              </article>
            ))}
          </section>
        ))}
      </div>
      <div className="col">
        <section className="panel">
          <h2>Je fais mon live</h2>
          <p className="muted">
            Sur ton compte TikTok. Viewzo lit les commentaires et t’envoie les
            acheteurs avec leur code.
          </p>
          <button onClick={() => setOpen("plan")}>
            <Icon name="live" size={18} />
            Annoncer mon live
          </button>
        </section>
        <section className="panel">
          <h2>Un créateur vend pour moi</h2>
          <p className="muted">
            Tu réserves une à trois heures. Il n’est payé que si au moins 80 %
            du temps est en direct.
          </p>
          <button className="secondary" onClick={() => setOpen("book")}>
            Réserver un créateur
          </button>
        </section>
      </div>

      {open === "plan" && (
        <Modal title="Annoncer mon live" onClose={() => setOpen(null)}>
          <PlanLive
            defaultTiktok={defaultTiktok}
            products={visible}
            onDone={done}
          />
        </Modal>
      )}
      {open === "book" && (
        <Modal title="Réserver un créateur" onClose={() => setOpen(null)}>
          <BookCreator products={visible} onDone={done} />
        </Modal>
      )}
      {dialog}
    </div>
  );
}

/** Which products the live sells; none ticked means all of them. */
export function PickProducts({
  products,
  chosen,
  onChange,
}: {
  products: { id: string; name: string; price: number }[];
  chosen: string[];
  onChange: (ids: string[]) => void;
}) {
  if (!products.length) {
    return (
      <p className="note pending">
        Mets d’abord des produits en ligne : le live les montre aux acheteurs.
      </p>
    );
  }
  return (
    <fieldset className={styles.pick}>
      <legend>Produits en vente</legend>
      <small className="muted">
        {chosen.length
          ? plural(chosen.length, "choisi")
          : "Rien de coché : tous tes produits en ligne."}
      </small>
      <div>
        {products.map((p) => (
          <label key={p.id} className="check">
            <input
              type="checkbox"
              checked={chosen.includes(p.id)}
              onChange={() =>
                onChange(
                  chosen.includes(p.id)
                    ? chosen.filter((x) => x !== p.id)
                    : [...chosen, p.id],
                )
              }
            />
            <span>{p.name}</span>
            <small className="muted">{formatFcfa(p.price)}</small>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function PlanLive({
  defaultTiktok,
  products,
  onDone,
}: {
  defaultTiktok: string;
  products: SellerProduct[];
  onDone: (created: boolean) => void;
}) {
  const [title, setTitle] = useState("");
  const [at, setAt] = useState("");
  const [tiktok, setTiktok] = useState(defaultTiktok);
  const [chosen, setChosen] = useState<string[]>([]);
  const [publicLive, setPublicLive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await sellerMarketApi.scheduleLive({
        title: title.trim(),
        startsAt: new Date(at).toISOString(),
        tiktokUsername: tiktok.trim() || undefined,
        productIds: chosen,
        public: publicLive,
      });
      onDone(true);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      <label>
        Titre
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Nouvelle collection wax"
          minLength={3}
          maxLength={80}
          required
        />
      </label>
      <label>
        Date et heure
        <input
          type="datetime-local"
          value={at}
          onChange={(e) => setAt(e.target.value)}
          required
        />
      </label>
      <label>
        Compte TikTok
        <input
          value={tiktok}
          onChange={(e) => setTiktok(e.target.value)}
          placeholder="@maboutique"
          maxLength={25}
          required
        />
      </label>
      <PickProducts products={products} chosen={chosen} onChange={setChosen} />
      <label className="check">
        <input
          type="checkbox"
          checked={publicLive}
          onChange={(e) => setPublicLive(e.target.checked)}
        />
        <span>Le montrer sur le Marché</span>
      </label>
      <p className="hint">
        Le jour J, ouvre le live depuis cette page. Des frais de service sont
        pris sur ton portefeuille au démarrage.
      </p>
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      <button disabled={busy}>
        {busy ? "Enregistrement…" : "Annoncer mon live"}
      </button>
    </form>
  );
}

function windowsText(windows: BookingWindow[]) {
  return windows
    .slice(0, 4)
    .map((w) => `${WEEKDAYS[w.day]} ${w.from} à ${w.to}`)
    .join(", ")
    .concat(windows.length > 4 ? "…" : "");
}

// "datetime-local" value two days from now at 18:00, in the browser's zone.
function inTwoDays() {
  const d = new Date(Date.now() + 2 * 24 * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T18:00`;
}

/** Videos a creator shows as examples of their work. */
export function Examples({ links }: { links: string[] }) {
  if (!links.length) return null;
  return (
    <p className={styles.examples}>
      Ses vidéos :{" "}
      {links.slice(0, 3).map((href, i) => (
        <a key={href} href={href} target="_blank" rel="noopener noreferrer">
          exemple {i + 1}
        </a>
      ))}
    </p>
  );
}

// Pick a creator, then the hour, the length, the products. The price goes in
// escrow until the live is done.
function BookCreator({
  products,
  onDone,
}: {
  products: SellerProduct[];
  onDone: (created: boolean) => void;
}) {
  const [creators, setCreators] = useState<BookableCreator[] | null>(null);
  const [picked, setPicked] = useState<BookableCreator | null>(null);
  const [title, setTitle] = useState("");
  const [at, setAt] = useState(inTwoDays);
  const [hours, setHours] = useState(1);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    sellerMarketApi.creators().then(setCreators, (e) => {
      setCreators([]);
      setError((e as Error).message);
    });
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      await sellerMarketApi.book({
        creatorId: picked.id,
        startsAt: new Date(at).toISOString(),
        hours,
        title: title.trim(),
        productIds: chosen,
      });
      onDone(true);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  if (!picked) {
    return (
      <>
        <p className="muted">
          Tu paies l’heure depuis ton solde : l’argent reste bloqué jusqu’au
          live. Annulation gratuite jusqu’à 24 heures avant.
        </p>
        {error && <p className="note refused">{error}</p>}
        {creators === null && <div className="skeleton" />}
        {creators?.length === 0 && !error && (
          <Empty
            icon="user"
            title="Aucun créateur ne prend de réservation dans ton pays"
          />
        )}
        <ul className="list">
          {creators?.map((c) => (
            <li key={c.id} className={`list-row ${styles.creator}`}>
              <div className="list-text">
                <strong>
                  {c.firstName ?? "Créateur"} · @{c.tiktokUsername}
                </strong>
                <span>
                  {count(c.followers)} abonnés ·{" "}
                  {c.livesDone
                    ? `${plural(c.livesDone, "live")} sur Viewzo`
                    : "premier live sur Viewzo"}
                </span>
                <span>Libre {windowsText(c.windows)}</span>
                <Examples links={c.exampleLinks} />
              </div>
              <div>
                <strong>{formatFcfa(c.hourlyRate)}</strong>
                <small className="muted">par heure</small>
                <button className="small" onClick={() => setPicked(c)}>
                  Choisir
                </button>
              </div>
            </li>
          ))}
        </ul>
      </>
    );
  }

  const price = picked.hourlyRate * hours;
  return (
    <form className="stack" onSubmit={submit}>
      <div className="list-row">
        <div className="list-text">
          <strong>
            {picked.firstName ?? "Créateur"} · @{picked.tiktokUsername}
          </strong>
          <span>Libre {windowsText(picked.windows)} (heure de son pays)</span>
        </div>
        <button type="button" className="link" onClick={() => setPicked(null)}>
          Changer
        </button>
      </div>
      <label>
        Titre du live
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Soldes de Noël"
          minLength={3}
          maxLength={80}
          required
        />
      </label>
      <div className="fields two">
        <label>
          Date et heure
          <input
            type="datetime-local"
            value={at}
            onChange={(e) => setAt(e.target.value)}
            required
          />
          <small className="hint">Au moins 24 heures à l’avance.</small>
        </label>
        <label>
          Durée
          <select
            value={hours}
            onChange={(e) => setHours(Number(e.target.value))}
          >
            {[1, 2, 3].map((h) => (
              <option key={h} value={h}>
                {plural(h, "heure")}
              </option>
            ))}
          </select>
        </label>
      </div>
      <PickProducts products={products} chosen={chosen} onChange={setChosen} />
      <p className="hint">
        Le créateur a 12 heures pour accepter, sinon tu es remboursé.
      </p>
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      <button disabled={busy}>
        {busy ? "Réservation…" : `Réserver pour ${formatFcfa(price)}`}
      </button>
    </form>
  );
}
