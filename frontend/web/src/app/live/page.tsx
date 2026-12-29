"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  formatFcfa,
  LIVE_STATUS_LABELS,
  LIVE_STATUS_TONES,
  LiveMode,
  LiveProduct,
  LiveSaleRow,
  liveApi,
  sellerMarketApi,
} from "@/lib/api";
import { capital, count, day, nearDayTime, plural } from "@/lib/format";
import { PickProducts } from "../boutique/lives";
import { CountryMultiSelect } from "../country-select";
import { LoadingCard } from "../loading-card";
import { Icon } from "../_shell/icons";
import { useRequireUser } from "../_shell/session";
import { Modal } from "../_ui/modal";
import { PageHead } from "../_ui/page-head";
import { Empty, Row } from "../_ui/parts";
import { isUnavailable, UNAVAILABLE } from "./unavailable";
import styles from "./live.module.css";

// "datetime-local" value for a time from now, in the browser's time zone.
function local(hoursFromNow: number) {
  const d = new Date(Date.now() + hoursFromNow * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:00`;
}

const TAKEN = ["INVITED", "ACCEPTED", "RUNNING", "ENDED"];

const isRunning = (s: LiveSaleRow) =>
  s.sessions.some((x) => x.status === "RUNNING");

/** When it is sold: a period, or the hour of one live. */
const when = (s: LiveSaleRow) =>
  s.mode === "CREATORS"
    ? `${day(s.startsAt)} au ${s.endsAt ? day(s.endsAt) : "?"}`
    : capital(nearDayTime(s.startsAt));

const creators = (s: LiveSaleRow) =>
  s.mode === "CREATORS"
    ? `${s.sessions.filter((x) => TAKEN.includes(x.status)).length} sur ${s.slots}`
    : s.mode === "SELF"
      ? "Toi"
      : `@${s.sessions[0]?.tiktokUsername ?? "?"}`;

// Seller's side of the live sales: the two weeks to come and every live.
export default function LivePage() {
  const user = useRequireUser();
  const [products, setProducts] = useState<LiveProduct[]>([]);
  const [sales, setSales] = useState<LiveSaleRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [off, setOff] = useState(false);
  const [creating, setCreating] = useState(false);

  const reload = useCallback(
    () =>
      Promise.all([liveApi.products(), liveApi.sales()])
        .then(([p, s]) => {
          setProducts(p);
          setSales(s);
        })
        .catch((e) => {
          if (isUnavailable(e)) setOff(true);
          else setError((e as Error).message);
        }),
    [],
  );

  useEffect(() => {
    if (user) reload();
  }, [user, reload]);

  if (!user) return <LoadingCard />;
  if (off || !user.profiles.some((p) => p.type === "ADVERTISER")) {
    return (
      <div className="page">
        <PageHead title="Ventes en live" />
        <Empty
          icon="live"
          title={off ? UNAVAILABLE : "Vendre demande le profil Annonceur"}
        >
          <Link className="button small" href="/dashboard">
            {off ? "Retour à l’accueil" : "Activer le profil"}
          </Link>
        </Empty>
      </div>
    );
  }

  return (
    <div className="page">
      <PageHead
        title="Ventes en live"
        hint="Des créateurs vendent tes produits pendant leurs lives TikTok"
      >
        <button className="coral" onClick={() => setCreating(true)}>
          <Icon name="plus" size={18} />
          Annoncer un live
        </button>
      </PageHead>
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      {sales === null && !error && <div className="skeleton" />}
      {sales?.length === 0 && (
        <Empty icon="live" title="Aucun live pour l’instant">
          <p>
            Viewzo lit les commentaires, repère les acheteurs et les envoie sur
            ton WhatsApp avec leur code. Tu livres et tu encaisses toi-même.
          </p>
        </Empty>
      )}
      {!!sales?.length && (
        <>
          <TwoWeeks sales={sales} />
          <SalesTable sales={sales} />
        </>
      )}
      <div className={`panel ${styles.toShop}`}>
        <ul className="list">
          <Row
            icon="shop"
            title="Tes produits se gèrent dans « Ma boutique »"
            detail="Un seul catalogue, un seul stock."
          >
            <Link
              className="button secondary small"
              href="/boutique?tab=produits"
            >
              Ouvrir mes produits
            </Link>
          </Row>
        </ul>
      </div>
      {creating && (
        <Modal title="Annoncer un live" onClose={() => setCreating(false)}>
          <NewLive
            products={products.filter((p) => p.active)}
            country={user.country}
            onDone={() => {
              setCreating(false);
              void reload();
            }}
          />
        </Modal>
      )}
    </div>
  );
}

const DAYS = 14;
const LETTERS = ["D", "L", "M", "M", "J", "V", "S"];

/** The days to come, with a bar for each live that is not over. */
function TwoWeeks({ sales }: { sales: LiveSaleRow[] }) {
  const [start] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  });
  const at = (i: number) =>
    new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
  // The column of a time: before 0 it already started.
  const column = (iso: string) => {
    const d = new Date(iso);
    const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    return Math.round((midnight.getTime() - start.getTime()) / 86_400_000);
  };
  const hours = sales
    .flatMap((s) => s.sessions)
    .filter((x) => x.scheduledAt && ["ACCEPTED", "RUNNING"].includes(x.status))
    .map((x) => column(x.scheduledAt!));
  const bars = sales
    .filter((s) =>
      ["PENDING_PAYMENT", "PENDING_REVIEW", "ACTIVE"].includes(s.status),
    )
    .map((s) => ({
      s,
      from: column(s.startsAt),
      to: column(s.endsAt ?? s.startsAt),
    }))
    .filter((b) => b.to >= 0 && b.from < DAYS)
    .sort((a, b) => a.from - b.from);

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Les deux semaines à venir</h2>
        <span className="muted">
          {day(at(0))} au {day(at(DAYS - 1))}
        </span>
      </div>
      <div className={styles.weeks}>
        {Array.from({ length: DAYS }, (_, i) => {
          const lives = hours.filter((h) => h === i).length;
          return (
            <div key={i} className={i === 0 ? styles.today : undefined}>
              <small>{LETTERS[at(i).getDay()]}</small>
              <b>{at(i).getDate()}</b>
              {lives > 0 && <em>{plural(lives, "live")}</em>}
            </div>
          );
        })}
        {bars.map(({ s, from, to }, n) => (
          <Link
            key={s.id}
            href={`/live/${s.id}`}
            className={`${styles[`tone${n % 4}`]}${from > DAYS / 2 ? ` ${styles.late}` : ""}`}
            style={{
              gridRow: n + 2,
              gridColumn: `${Math.max(0, from) + 1} / ${Math.min(DAYS, to + 1) + 1}`,
            }}
            title={`${s.title}, ${when(s)}`}
          >
            {s.title}
          </Link>
        ))}
      </div>
      {bars.length === 0 && (
        <p className="muted">Rien de prévu : annonce ton prochain live.</p>
      )}
    </section>
  );
}

function SalesTable({ sales }: { sales: LiveSaleRow[] }) {
  return (
    <div className="panel table-panel">
      <div className="table-scroll">
        <table className="lines">
          <thead>
            <tr>
              <th scope="col">Live</th>
              <th scope="col">État</th>
              <th scope="col">Créateurs</th>
              <th scope="col">Budget</th>
              <th scope="col">Intéressés</th>
              <th scope="col">
                <span className="sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {sales.map((s) => {
              const waits =
                s.mode === "BOOKING" && s.sessions[0]?.status === "INVITED";
              const main = isRunning(s) || s.status === "PENDING_PAYMENT";
              return (
                <tr key={s.id}>
                  <th scope="row">
                    {s.title}
                    <small className="under">
                      {when(s)}
                      {s.demo ? " · essai" : ""}
                    </small>
                    {s.statusReason && (
                      <small className="under error">{s.statusReason}</small>
                    )}
                  </th>
                  <td data-label="État">
                    <span
                      className={`pill ${isRunning(s) ? "refused" : waits ? "pending" : LIVE_STATUS_TONES[s.status]}`}
                    >
                      {isRunning(s)
                        ? "En direct"
                        : waits
                          ? "Attend sa réponse"
                          : LIVE_STATUS_LABELS[s.status]}
                    </span>
                  </td>
                  <td data-label="Créateurs">{creators(s)}</td>
                  <td data-label="Budget">
                    {s.mode === "SELF" ? (
                      "Aucun"
                    ) : (
                      <>
                        {s.spent > 0 && <b>{count(s.spent)} sur </b>}
                        {formatFcfa(s.budget)}
                      </>
                    )}
                  </td>
                  <td data-label="Intéressés">{count(s._count.leads)}</td>
                  <td className="end">
                    <Link
                      className={`button small${main ? "" : " secondary"}`}
                      href={`/live/${s.id}`}
                    >
                      {s.status === "PENDING_PAYMENT"
                        ? "Payer"
                        : isRunning(s)
                          ? "Suivre"
                          : "Voir"}
                    </Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function NewLive({
  products,
  country,
  onDone,
}: {
  products: LiveProduct[];
  country: string;
  onDone: () => void;
}) {
  const [mode, setMode] = useState<LiveMode>("CREATORS");
  const [title, setTitle] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [from, setFrom] = useState(() => local(1));
  const [to, setTo] = useState(() => local(24 * 7));
  const [slots, setSlots] = useState("3");
  const [budget, setBudget] = useState("30000");
  const [countries, setCountries] = useState<string[]>([country]);
  const [username, setUsername] = useState("");
  const [demo, setDemo] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const perPlace =
    Number(slots) > 0 ? Math.floor(Number(budget) / Number(slots)) : 0;

  // The shop already knows its WhatsApp and its TikTok account.
  useEffect(() => {
    sellerMarketApi.shop().then(
      ({ shop }) => {
        if (!shop) return;
        setWhatsapp((v) => v || shop.whatsapp);
        setUsername((v) => v || (shop.tiktok ?? ""));
      },
      () => {},
    );
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const base = {
      title,
      mode,
      whatsapp,
      startsAt: new Date(from).toISOString(),
      demo,
      productIds: chosen,
    };
    try {
      await liveApi.create(
        mode === "SELF"
          ? { ...base, tiktokUsername: username }
          : {
              ...base,
              endsAt: new Date(to).toISOString(),
              slots: Number(slots),
              budget: Number(budget),
              countries,
            },
      );
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const number = (value: string, set: (v: string) => void) => ({
    inputMode: "numeric" as const,
    value,
    required: true,
    onChange: (e: { target: { value: string } }) =>
      set(e.target.value.replace(/\D/g, "").slice(0, 9)),
  });
  return (
    <form className="stack" onSubmit={submit}>
      <div className="choices two" role="group" aria-label="Qui fait le live">
        {(
          [
            ["CREATORS", "Des créateurs", "Ils vendent pour toi"],
            ["SELF", "Moi", "Sur ton compte TikTok"],
          ] as const
        ).map(([key, label, detail]) => (
          <button
            key={key}
            type="button"
            className="choice"
            aria-pressed={mode === key}
            onClick={() => setMode(key)}
          >
            <strong>{label}</strong>
            <small>{detail}</small>
          </button>
        ))}
      </div>
      <label>
        Titre
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Vente de pagnes du samedi"
          minLength={3}
          maxLength={80}
          required
        />
      </label>
      {mode === "CREATORS" ? (
        <>
          <div className="fields two">
            <label>
              Du
              <input
                type="datetime-local"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                required
              />
            </label>
            <label>
              Au
              <input
                type="datetime-local"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                required
              />
            </label>
          </div>
          <p className="hint">
            Chaque créateur choisit son heure dans cette période.
          </p>
          <div className="fields two">
            <label>
              Nombre de créateurs
              <input {...number(slots, setSlots)} />
            </label>
            <label>
              Budget (FCFA)
              <input {...number(budget, setBudget)} />
            </label>
          </div>
          <p className="note">
            Au plus {formatFcfa(perPlace)} par créateur, selon ses spectateurs.
            Ce qui n’est pas dépensé revient sur ton solde.
          </p>
          <label className="where">
            Pays des créateurs
            <CountryMultiSelect
              value={countries}
              onChange={setCountries}
              required
            />
          </label>
        </>
      ) : (
        <>
          <div className="fields two">
            <label>
              Date et heure
              <input
                type="datetime-local"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                required
              />
            </label>
            <label>
              Ton compte TikTok
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="@maboutique"
                pattern="@?[A-Za-z0-9._]{2,24}"
                required
              />
            </label>
          </div>
          <p className="hint">
            Viewzo lit les commentaires pour un forfait, pris sur ton solde au
            début du live.
          </p>
        </>
      )}
      <label>
        WhatsApp où les acheteurs t’écrivent
        <input
          type="tel"
          value={whatsapp}
          onChange={(e) => setWhatsapp(e.target.value)}
          placeholder="+228 90 00 00 00"
          pattern="\+?[\d\s.\-]{8,20}"
          required
        />
      </label>
      <PickProducts products={products} chosen={chosen} onChange={setChosen} />
      <label className="check">
        <input
          type="checkbox"
          checked={demo}
          onChange={(e) => setDemo(e.target.checked)}
        />
        <span>Pour essayer : commentaires d’exemple, rien n’est payé</span>
      </label>
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      <button disabled={busy}>
        {busy
          ? "Enregistrement…"
          : mode === "CREATORS"
            ? "Créer l’offre"
            : "Annoncer mon live"}
      </button>
    </form>
  );
}
