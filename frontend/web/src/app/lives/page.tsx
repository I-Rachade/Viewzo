"use client";

import Link from "next/link";
import { ReactNode, useCallback, useEffect, useState } from "react";
import {
  BookingWindow,
  CreatorLiveHome,
  CreatorLiveSession,
  creatorLiveApi,
  formatFcfa,
  LiveOfferForCreator,
  PAYOUT_LABELS,
  SESSION_STATUS_LABELS,
  SESSION_STATUS_TONES,
  WEEKDAYS,
} from "@/lib/api";
import {
  capital,
  count,
  day,
  dayTime,
  nearDayTime,
  plural,
} from "@/lib/format";
import { isUnavailable, UNAVAILABLE } from "../live/unavailable";
import { Thumb } from "../live/parts";
import { LoadingCard } from "../loading-card";
import { Icon } from "../_shell/icons";
import { useRequireUser } from "../_shell/session";
import { useAsk } from "../_ui/ask";
import { Menu } from "../_ui/menu";
import { Modal } from "../_ui/modal";
import { PageHead } from "../_ui/page-head";
import { Empty, Row } from "../_ui/parts";
import { Switch } from "../_ui/switch";
import { Tabs } from "../_ui/tabs";
import { Prepare } from "./prepare";
import styles from "../live/live.module.css";

// "datetime-local" value of a date, in the browser's time zone.
function toLocal(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** First full hour that is both in the period and to come. */
function firstHour(offer: LiveOfferForCreator) {
  const d = new Date(Math.max(Date.now(), new Date(offer.startsAt).getTime()));
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return toLocal(d);
}

type Tab = "repondre" | "prevus" | "offres" | "agenda";
type Act = (action: () => Promise<unknown>) => Promise<boolean>;
type Rules = CreatorLiveHome["rules"];

// Creators' side of live selling: bookings and invitations to answer, their
// own lives, the open offers, and when shops can book them.
export default function CreatorLivesPage() {
  const user = useRequireUser();
  const [home, setHome] = useState<CreatorLiveHome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [off, setOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState<Tab | null>(null);
  const [help, setHelp] = useState(false);

  const reload = useCallback(
    () =>
      creatorLiveApi.home().then(setHome, (e) => {
        if (isUnavailable(e)) setOff(true);
        else setError((e as Error).message);
      }),
    [],
  );

  useEffect(() => {
    if (user) reload();
  }, [user, reload]);

  const act: Act = async (action) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await reload();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!user || (!home && !error && !off)) return <LoadingCard />;
  if (!home) {
    return (
      <div className="page">
        <PageHead title="Lives de vente" />
        <Empty icon="live" title={off ? UNAVAILABLE : (error ?? "")}>
          <Link className="button small" href="/dashboard">
            Retour à l’accueil
          </Link>
        </Empty>
      </div>
    );
  }

  const { eligibility, rules, offers } = home;
  const asked = home.sessions.filter((s) => s.status === "INVITED");
  const planned = home.sessions
    .filter((s) => s.status === "ACCEPTED" || s.status === "RUNNING")
    .sort((a, b) => startOf(a).localeCompare(startOf(b)));
  const past = home.sessions.filter(
    (s) => !["INVITED", "ACCEPTED", "RUNNING"].includes(s.status),
  );
  const tab: Tab =
    chosen ??
    (asked.length
      ? "repondre"
      : planned.length || !offers.length
        ? "prevus"
        : "offres");
  const next = planned[0];

  return (
    <div className="page">
      <PageHead
        title="Lives de vente"
        hint={
          eligibility.tiktok
            ? `@${eligibility.tiktok.username} · ${count(eligibility.tiktok.followers)} abonnés`
            : "Vends les produits d’une boutique pendant ton live TikTok"
        }
      >
        <button className="secondary" onClick={() => setHelp(true)}>
          Comment ça marche
        </button>
      </PageHead>
      {!eligibility.eligible && (
        <div className="panel alert">
          <p>{eligibility.reason}</p>
          <div className="actions">
            <Link className="button small" href="/comptes">
              Mes comptes
            </Link>
          </div>
        </div>
      )}
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      <Tabs
        label="Lives de vente"
        value={tab}
        onChange={setChosen}
        tabs={[
          { key: "repondre", label: "À répondre", count: asked.length },
          { key: "prevus", label: "Prévus", count: planned.length },
          { key: "offres", label: "Offres", count: offers.length },
          ...(eligibility.eligible
            ? [{ key: "agenda" as const, label: "Mon agenda" }]
            : []),
        ]}
      />

      {tab === "repondre" && (
        <div className="split wide-left">
          <div className="col">
            {asked.length === 0 && (
              <Empty icon="check" title="Tu as répondu à tout le monde">
                <p>
                  Quand une boutique te réserve ou t’invite, sa demande arrive
                  ici.
                </p>
              </Empty>
            )}
            {asked.map((s) =>
              s.booking ? (
                <Booking key={s.id} session={s} busy={busy} act={act} />
              ) : (
                <Offer
                  key={s.id}
                  offer={s.offer}
                  busy={busy}
                  canAccept={eligibility.eligible}
                  title={`${s.offer.shop ?? "Une boutique"} t’invite`}
                  onAccept={(at) =>
                    act(() => creatorLiveApi.respond(s.id, true, at))
                  }
                  onDecline={() =>
                    act(() => creatorLiveApi.respond(s.id, false))
                  }
                />
              ),
            )}
          </div>
          <div className="col">
            {next && (
              <Planned
                session={next}
                title="Ton prochain live"
                rules={rules}
                busy={busy}
                act={act}
              />
            )}
            {offers.slice(0, 2).map((o) => (
              <section key={o.id} className="panel">
                <div className="panel-head">
                  <h2>{o.title}</h2>
                  <span className="pill neutral">
                    {plural(o.placesLeft, "place")}
                  </span>
                </div>
                <p className="muted">{pay(o)}</p>
                <button
                  type="button"
                  className="secondary small"
                  onClick={() => setChosen("offres")}
                >
                  Voir l’offre
                </button>
              </section>
            ))}
          </div>
        </div>
      )}

      {tab === "prevus" && (
        <>
          {planned.length === 0 && (
            <Empty icon="live" title="Aucun live prévu">
              <p>
                {offers.length
                  ? "Choisis une offre : tu fixes toi-même l’heure de ton live."
                  : "Tu reçois une notification dès qu’une boutique te cherche."}
              </p>
              {offers.length > 0 && (
                <button className="small" onClick={() => setChosen("offres")}>
                  Voir les offres
                </button>
              )}
            </Empty>
          )}
          {planned.length > 0 && (
            <div className="split even">
              {planned.map((s) => (
                <Planned
                  key={s.id}
                  session={s}
                  rules={rules}
                  busy={busy}
                  act={act}
                />
              ))}
            </div>
          )}
          <Past sessions={past} />
        </>
      )}

      {tab === "offres" &&
        (offers.length === 0 ? (
          <Empty icon="live" title="Aucune offre pour l’instant">
            <p>
              {eligibility.eligible
                ? "Tu reçois une notification dès qu’une offre s’ouvre."
                : "Les offres s’affichent ici dès que ton profil est prêt."}
            </p>
          </Empty>
        ) : (
          <div className="split even">
            {offers.map((o) => (
              <Offer
                key={o.id}
                offer={o}
                busy={busy}
                canAccept={eligibility.eligible}
                onAccept={(at) => act(() => creatorLiveApi.accept(o.id, at))}
              />
            ))}
          </div>
        ))}

      {tab === "agenda" && <Agenda />}

      {help && (
        <Modal title="Comment ça marche" onClose={() => setHelp(false)}>
          <Help rules={rules} />
        </Modal>
      )}
    </div>
  );
}

const startOf = (s: CreatorLiveSession) =>
  s.booking?.startsAt ?? s.scheduledAt ?? s.offer.startsAt;

const pay = (o: LiveOfferForCreator) =>
  o.demo
    ? "Pour essayer : rien n’est payé."
    : `${formatFcfa(o.ratePer100)} par 100 spectateurs au plus fort, jusqu’à ${formatFcfa(o.maxEarning)}`;

function Help({ rules }: { rules: Rules }) {
  return (
    <>
      <ol className="steps-text">
        <li>
          Une boutique te réserve à l’heure, ou tu choisis une offre ouverte.
        </li>
        <li>
          Tu montres ses produits pendant ton live TikTok. Viewzo lit les
          commentaires et te dit quoi répondre à chaque acheteur.
        </li>
        <li>
          Les acheteurs écrivent à la boutique avec leur code. Tu n’as rien à
          livrer.
        </li>
      </ol>
      <ul className="list">
        <Row
          icon="wallet"
          title="Live réservé"
          detail="Un prix fixe, payé si au moins 80 % du temps est en direct sur TikTok."
        />
        <Row
          icon="users"
          title="Offre ouverte"
          detail={`Payée selon tes spectateurs au plus fort, à partir de ${rules.minMinutes} minutes.`}
        />
        <Row
          icon="alert"
          tone="pending"
          title="Si tu te retires"
          detail={`Plus de nouveau live pendant ${rules.blockDays} jours. Après ${rules.banAfter} retraits de suite, plus de lives du tout. Un live accepté et pas fait compte comme un retrait.`}
        />
      </ul>
    </>
  );
}

/** What is to sell: a picture, the name and the price. */
function Wares({ products }: { products: LiveOfferForCreator["products"] }) {
  if (!products.length) return null;
  return (
    <ul className={styles.wares}>
      {products.slice(0, 4).map((p, i) => (
        <li key={i}>
          <Thumb url={p.imageUrl} />
          <div>
            <strong>{p.name}</strong>
            <small>{formatFcfa(p.price)}</small>
          </div>
        </li>
      ))}
      {products.length > 4 && (
        <li className="muted">et {plural(products.length - 4, "autre")}</li>
      )}
    </ul>
  );
}

function Deal({ items }: { items: [string, ReactNode, boolean?][] }) {
  return (
    <dl className={styles.deal}>
      {items.map(([label, value, gain]) => (
        <div key={label} className={gain ? styles.gain : undefined}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

// A shop booked the creator's live: fixed hour and price, 12 hours to answer.
function Booking({
  session,
  busy,
  act,
}: {
  session: CreatorLiveSession;
  busy: boolean;
  act: Act;
}) {
  const b = session.booking!;
  const { ask, dialog } = useAsk();
  const hours = b.endsAt
    ? Math.round(
        (new Date(b.endsAt).getTime() - new Date(b.startsAt).getTime()) /
          3_600_000,
      )
    : 0;
  async function decline() {
    const yes = await ask({
      title: "Refuser cette réservation ?",
      text: "La boutique est remboursée. Cela ne compte pas comme un retrait.",
      action: "Refuser",
      danger: true,
    });
    if (yes !== null) {
      await act(() => creatorLiveApi.respond(session.id, false));
    }
  }
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>{session.offer.shop ?? "Une boutique"} réserve ton live</h2>
          <span className="muted">{session.offer.title}</span>
        </div>
        {b.respondBy && (
          <span className="pill pending">
            Réponds avant {nearDayTime(b.respondBy)}
          </span>
        )}
      </div>
      <Deal
        items={[
          ["Quand", capital(nearDayTime(b.startsAt))],
          ["Durée", plural(hours, "heure")],
          ["Tu reçois", formatFcfa(b.earning), true],
        ]}
      />
      <Wares products={session.offer.products} />
      <p className="muted">
        Payé si au moins 80 % du temps est en direct sur TikTok.
      </p>
      <div className="choices two">
        <button
          disabled={busy}
          onClick={() => act(() => creatorLiveApi.respond(session.id, true))}
        >
          Accepter
        </button>
        <button className="secondary" disabled={busy} onClick={decline}>
          Refuser
        </button>
      </div>
      {dialog}
    </section>
  );
}

// An open offer or an invitation: the creator picks the hour.
function Offer({
  offer,
  title,
  busy,
  canAccept,
  onAccept,
  onDecline,
}: {
  offer: LiveOfferForCreator;
  title?: string;
  busy: boolean;
  canAccept: boolean;
  onAccept: (scheduledAt: string) => Promise<boolean>;
  onDecline?: () => void;
}) {
  const [when, setWhen] = useState(() => firstHour(offer));
  const [min] = useState(() =>
    toLocal(new Date(Math.max(Date.now(), new Date(offer.startsAt).getTime()))),
  );
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>{title ?? offer.title}</h2>
          <span className="muted">{title ? offer.title : offer.shop}</span>
        </div>
        {offer.placesLeft != null && (
          <span className="pill neutral">
            {plural(offer.placesLeft, "place")}
          </span>
        )}
      </div>
      {offer.demo ? (
        <p className="note">{pay(offer)}</p>
      ) : (
        <Deal
          items={[
            [
              "Période",
              `${day(offer.startsAt)} au ${offer.endsAt ? day(offer.endsAt) : "?"}`,
            ],
            ["Par 100 spectateurs", formatFcfa(offer.ratePer100)],
            ["Jusqu’à", formatFcfa(offer.maxEarning), true],
          ]}
        />
      )}
      <Wares products={offer.products} />
      {canAccept && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void onAccept(new Date(when).toISOString());
          }}
        >
          <label>
            L’heure de ton live
            <input
              type="datetime-local"
              value={when}
              min={min}
              max={offer.endsAt ? toLocal(new Date(offer.endsAt)) : undefined}
              onChange={(e) => setWhen(e.target.value)}
              required
            />
          </label>
          <div className={onDecline ? "choices two" : "stack"}>
            <button disabled={busy}>Accepter</button>
            {onDecline && (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={onDecline}
              >
                Refuser
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

// A live to come: what to prepare, and the way to its screen.
function Planned({
  session: s,
  title,
  rules,
  busy,
  act,
}: {
  session: CreatorLiveSession;
  title?: string;
  rules: Rules;
  busy: boolean;
  act: Act;
}) {
  const [moving, setMoving] = useState(false);
  const [when, setWhen] = useState(() =>
    s.scheduledAt ? toLocal(new Date(s.scheduledAt)) : "",
  );
  const { ask, dialog } = useAsk();
  const running = s.status === "RUNNING";
  async function withdraw() {
    const yes = await ask({
      title: "Te retirer de ce live ?",
      text: `${s.booking ? "La boutique est remboursée. " : ""}Tu ne pourras plus accepter de live pendant ${rules.blockDays} jours.`,
      action: "Me retirer",
      danger: true,
    });
    if (yes !== null) await act(() => creatorLiveApi.withdraw(s.id));
  }
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>{title ?? s.offer.title}</h2>
          <span className="muted">
            {title
              ? s.offer.title
              : s.offer.shop
                ? `Pour ${s.offer.shop}`
                : null}
          </span>
        </div>
        <span className="head-end">
          <span className={`pill${running ? " refused" : ""}`}>
            {running ? "En direct" : capital(nearDayTime(startOf(s)))}
          </span>
          {!running && (
            <Menu label={`Autres actions pour ${s.offer.title}`}>
              {!s.booking && (
                <button type="button" onClick={() => setMoving(true)}>
                  Changer l’heure
                </button>
              )}
              <button
                type="button"
                className="danger-link"
                disabled={busy}
                onClick={withdraw}
              >
                Me retirer
              </button>
            </Menu>
          )}
        </span>
      </div>
      {s.booking && (
        <Deal
          items={[["Tu reçois", formatFcfa(s.booking.earning), true]]}
        />
      )}
      {!running && (
        <Prepare session={s.id} products={s.offer.products.length} />
      )}
      <Link
        className={`button${running ? " coral" : " secondary"}`}
        href={`/lives/${s.id}`}
      >
        {running ? "Suivre mon live" : "Préparer mon live"}
      </Link>
      {moving && (
        <Modal title="Changer l’heure" onClose={() => setMoving(false)}>
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              const at = new Date(when).toISOString();
              if (await act(() => creatorLiveApi.reschedule(s.id, at))) {
                setMoving(false);
              }
            }}
          >
            <label>
              Nouvelle heure
              <input
                type="datetime-local"
                value={when}
                max={
                  s.offer.endsAt ? toLocal(new Date(s.offer.endsAt)) : undefined
                }
                onChange={(e) => setWhen(e.target.value)}
                required
              />
              {s.offer.endsAt && (
                <small className="hint">
                  Au plus tard : {dayTime(s.offer.endsAt)}
                </small>
              )}
            </label>
            <button disabled={busy}>Enregistrer</button>
          </form>
        </Modal>
      )}
      {dialog}
    </section>
  );
}

function Past({ sessions }: { sessions: CreatorLiveSession[] }) {
  if (!sessions.length) return null;
  return (
    <section className="panel">
      <h2>Déjà faits</h2>
      <ul className="list">
        {sessions.map((s) => (
          <Row
            key={s.id}
            icon="live"
            tone="neutral"
            title={s.offer.title}
            detail={[
              s.startedAt && dayTime(s.startedAt),
              s.status === "ENDED" &&
                `${plural(s.peakViewers, "spectateur")} au plus fort`,
              s.status === "ENDED" && !s.earned && PAYOUT_LABELS[s.payout],
              s.payoutReason,
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            {s.earned > 0 ? (
              <strong className="amount">{formatFcfa(s.earned)}</strong>
            ) : (
              s.status !== "ENDED" && (
                <span className={`pill ${SESSION_STATUS_TONES[s.status]}`}>
                  {SESSION_STATUS_LABELS[s.status]}
                </span>
              )
            )}
            {s.startedAt && (
              <Link className="link" href={`/lives/${s.id}`}>
                Bilan
              </Link>
            )}
          </Row>
        ))}
      </ul>
    </section>
  );
}

// When shops can book the creator's live, and the price of the hour.
function Agenda() {
  const [rate, setRate] = useState("");
  const [windows, setWindows] = useState<BookingWindow[]>([]);
  const [active, setActive] = useState(true);
  const [limits, setLimits] = useState<{
    min: number;
    max: number;
    commission: number;
  } | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    creatorLiveApi.availability().then(
      (a) => {
        setRate(a.hourlyRate ? String(a.hourlyRate) : "");
        setWindows(a.windows);
        setActive(a.hourlyRate ? a.active : true);
        setLimits(a.limits);
      },
      (e) => setError((e as Error).message),
    );
  }, []);

  const change = (i: number, patch: Partial<BookingWindow>) =>
    setWindows((ws) => ws.map((w, j) => (j === i ? { ...w, ...patch } : w)));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await creatorLiveApi.setAvailability({
        hourlyRate: Number(rate),
        windows,
        active,
      });
      setSaved(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!limits) {
    return error ? (
      <p className="note refused">{error}</p>
    ) : (
      <div className="skeleton" />
    );
  }
  const n = Number(rate) || 0;
  const mine = n - Math.ceil((n * limits.commission) / 100);
  return (
    <form className="split wide-left" onSubmit={save}>
      <section className="panel stack">
        <div>
          <h2>Mes créneaux</h2>
          <p className="muted">
            Les boutiques te réservent dans ces heures, au moins 24 heures à
            l’avance. Ce sont les heures de ton pays.
          </p>
        </div>
        {windows.length === 0 && (
          <p className="note pending">
            Sans créneau, aucune boutique ne peut te réserver.
          </p>
        )}
        {windows.map((w, i) => (
          <div className={styles.slot} key={i}>
            <label>
              Jour
              <select
                value={w.day}
                onChange={(e) => change(i, { day: Number(e.target.value) })}
              >
                {WEEKDAYS.map((d, k) => (
                  <option key={d} value={k}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <label>
              De
              <input
                type="time"
                value={w.from}
                onChange={(e) => change(i, { from: e.target.value })}
                required
              />
            </label>
            <label>
              À
              <input
                type="time"
                value={w.to === "24:00" ? "23:59" : w.to}
                onChange={(e) => change(i, { to: e.target.value })}
                required
              />
            </label>
            <button
              type="button"
              className="icon-button"
              aria-label={`Retirer le créneau du ${WEEKDAYS[w.day].toLowerCase()}`}
              onClick={() => setWindows((ws) => ws.filter((_, j) => j !== i))}
            >
              <Icon name="close" size={18} />
            </button>
          </div>
        ))}
        {windows.length < 21 && (
          <button
            type="button"
            className="secondary"
            onClick={() =>
              setWindows((ws) => [...ws, { day: 5, from: "18:00", to: "22:00" }])
            }
          >
            <Icon name="plus" size={18} />
            Ajouter un créneau
          </button>
        )}
      </section>
      <div className="col">
        <section className="panel stack">
          <h2>Mon tarif</h2>
          <label>
            Prix d’une heure (FCFA)
            <input
              inputMode="numeric"
              value={rate}
              onChange={(e) =>
                setRate(e.target.value.replace(/\D/g, "").slice(0, 7))
              }
              required
            />
            <small className="hint">
              Entre {formatFcfa(limits.min)} et {formatFcfa(limits.max)}.
            </small>
          </label>
          {n > 0 && (
            <Deal
              items={[
                ["Tu reçois, par heure", formatFcfa(mine), true],
                ["Part Viewzo", `${limits.commission} %`],
              ]}
            />
          )}
          <div className="switch-line">
            <div>
              <strong>Ouvert aux réservations</strong>
              <small className="muted">
                Tu acceptes ou refuses chaque demande sous 12 heures.
              </small>
            </div>
            <Switch
              label="Ouvert aux réservations"
              checked={active}
              onChange={setActive}
            />
          </div>
          {error && (
            <p className="note refused" role="alert">
              {error}
            </p>
          )}
          {saved && (
            <p className="note paid" role="status">
              Agenda enregistré.
            </p>
          )}
          <button disabled={busy}>
            {busy ? "Enregistrement…" : "Enregistrer"}
          </button>
        </section>
      </div>
    </form>
  );
}
