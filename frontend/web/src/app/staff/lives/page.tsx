"use client";

import Link from "next/link";
import { FormEvent, ReactNode, useCallback, useState } from "react";
import {
  contactOf,
  formatFcfa,
  LIVE_STATUS_LABELS,
  LIVE_STATUS_TONES,
  LiveRate,
  nameOf,
  PAYOUT_LABELS,
  SESSION_STATUS_LABELS,
  staffLiveApi,
  StaffLiveRow,
  StaffLiveSession,
} from "@/lib/api";
import { count, day, dayTime, plural } from "@/lib/format";
import { useSession } from "../../_shell/session";
import { Filters } from "../../_ui/filters";
import { Modal } from "../../_ui/modal";
import { PageHead } from "../../_ui/page-head";
import { Empty } from "../../_ui/parts";
import { countryName } from "../../country-select";
import { LoadingCard } from "../../loading-card";
import { Toast } from "../../toast";
import { Reason, useAsk } from "../_sections/ask";
import { Facts } from "../_sections/parts";
import { useQueue } from "../_sections/use-queue";
import { useMember } from "../_sections/use-staff";

type View = "TODO" | "OPEN" | "DONE";
type Work =
  | { kind: "offer"; id: string; live: StaffLiveRow }
  | { kind: "audience"; id: string; session: StaffLiveSession };

const todo = async (): Promise<Work[]> => {
  const [sessions, lives] = await Promise.all([
    staffLiveApi.sessions("TO_REVIEW"),
    staffLiveApi.list("PENDING_REVIEW"),
  ]);
  return [
    ...sessions.map((s) => ({ kind: "audience" as const, id: s.id, session: s })),
    ...lives.map((l) => ({ kind: "offer" as const, id: l.id, live: l })),
  ];
};
const offers = (lists: StaffLiveRow[][]): Work[] =>
  lists
    .flat()
    .sort((a, b) => b.startsAt.localeCompare(a.startsAt))
    .map((l) => ({ kind: "offer", id: l.id, live: l }));
const open = async () =>
  offers(
    await Promise.all([
      staffLiveApi.list("ACTIVE"),
      staffLiveApi.list("PENDING_PAYMENT"),
    ]),
  );
const done = async () =>
  offers(
    await Promise.all([
      staffLiveApi.list("COMPLETED"),
      staffLiveApi.list("REJECTED"),
      staffLiveApi.list("CANCELLED"),
    ]),
  );
const LOADERS: Record<View, () => Promise<Work[]>> = {
  TODO: todo,
  OPEN: open,
  DONE: done,
};

const minutes = (from: string | null, to: string | null) =>
  from && to
    ? Math.round((new Date(to).getTime() - new Date(from).getTime()) / 60_000)
    : 0;

export default function LivesPage() {
  const me = useMember();
  const { modules } = useSession();
  if (!me) return <LoadingCard />;
  if (!modules.includes("LIVE_SALES")) {
    return (
      <div className="page">
        <PageHead title="Lives TikTok" />
        <section className="panel">
          <Empty icon="live" title="La vente en live est éteinte">
            {me.admin && <Link href="/staff/reglages">Ouvrir les modules</Link>}
          </Empty>
        </section>
      </div>
    );
  }
  return <Lives canDecide={me.moderates} canPrice={me.admin} />;
}

function Lives({
  canDecide,
  canPrice,
}: {
  canDecide: boolean;
  canPrice: boolean;
}) {
  const [view, setView] = useState<View>("TODO");
  const waiting = useQueue(LOADERS.TODO);
  const other = useQueue(LOADERS[view === "TODO" ? "OPEN" : view]);
  const list = view === "TODO" ? waiting : other;
  const [picked, setPicked] = useState<Work | null>(null);
  const [pricing, setPricing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const audiences = waiting.items?.filter((w) => w.kind === "audience") ?? [];
  const toValidate = (waiting.items?.length ?? 0) - audiences.length;
  const strange = audiences.find(
    (w) =>
      w.kind === "audience" &&
      w.session.followers !== null &&
      w.session.peakViewers > w.session.followers,
  );

  async function act(action: () => Promise<unknown>, text: string) {
    if (await list.act(action)) {
      setPicked(null);
      setToast(text);
      if (view !== "TODO") void waiting.reload();
      else void other.reload();
    }
  }

  return (
    <div className="page">
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
      <PageHead
        title="Lives TikTok"
        hint={
          waiting.items
            ? [
                toValidate > 0 &&
                  plural(toValidate, "offre à valider", "offres à valider"),
                audiences.length > 0 &&
                  plural(audiences.length, "audience à contrôler", "audiences à contrôler"),
              ]
                .filter(Boolean)
                .join(", ") || "Rien à traiter"
            : undefined
        }
      >
        <button
          type="button"
          className="small secondary"
          onClick={() => setPricing(!pricing)}
        >
          {pricing ? "Voir les lives" : "Tarifs"}
        </button>
      </PageHead>
      {pricing ? (
        <Rates canEdit={canPrice} />
      ) : (
        <>
          <Filters
            label="Lives affichés"
            value={view}
            onChange={setView}
            options={[
              { key: "TODO", label: "À traiter", count: waiting.items?.length },
              { key: "OPEN", label: "Ouverts" },
              { key: "DONE", label: "Terminés" },
            ]}
          />
          {list.error && (
            <p className="note refused" role="alert">
              {list.error}
            </p>
          )}
          {!list.items && !list.error && <div className="skeleton" />}
          {list.items?.length === 0 && (
            <section className="panel">
              <Empty
                icon="live"
                title={view === "TODO" ? "Rien à traiter" : "Aucun live ici"}
              />
            </section>
          )}
          {!!list.items?.length && (
            <section className="panel table-panel">
              <table className="lines">
                <thead>
                  <tr>
                    <th>Live</th>
                    <th>Boutique</th>
                    <th>{view === "TODO" ? "À faire" : "État"}</th>
                    <th>Abonnés</th>
                    <th>Audience lue</th>
                    <th>En jeu</th>
                    <th>
                      <span className="sr-only">Action</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {list.items.map((w) => (
                    <Line
                      key={`${w.kind}-${w.id}`}
                      work={w}
                      todo={view === "TODO"}
                      onOpen={() => setPicked(w)}
                    />
                  ))}
                </tbody>
              </table>
            </section>
          )}
          {view === "TODO" && strange?.kind === "audience" && (
            <p className="note pending">
              <b>
                {count(strange.session.peakViewers)} spectateurs pour{" "}
                {plural(strange.session.followers!, "abonné")}.
              </b>{" "}
              L’écart mérite un contrôle avant de payer{" "}
              {strange.session.creator?.firstName ??
                `@${strange.session.tiktokUsername}`}
              .
            </p>
          )}
        </>
      )}
      {picked?.kind === "offer" && (
        <Offer
          live={picked.live}
          canDecide={canDecide}
          busy={list.busy}
          error={list.error}
          act={act}
          onClose={() => setPicked(null)}
        />
      )}
      {picked?.kind === "audience" && (
        <Audience
          session={picked.session}
          canDecide={canDecide}
          busy={list.busy}
          error={list.error}
          act={act}
          onClose={() => setPicked(null)}
        />
      )}
    </div>
  );
}

function Line({
  work: w,
  todo,
  onOpen,
}: {
  work: Work;
  todo: boolean;
  onOpen: () => void;
}) {
  const row = (cells: {
    title: string;
    detail: string;
    shop: string;
    state: ReactNode;
    followers: string;
    peak: string;
    money: string;
    action: string;
    main?: boolean;
  }) => (
    <tr>
      <td>
        <span>
          <strong>{cells.title}</strong>
          <small className="muted under">{cells.detail}</small>
        </span>
      </td>
      <td data-label="Boutique">{cells.shop}</td>
      <td data-label={todo ? "À faire" : "État"}>{cells.state}</td>
      <td data-label="Abonnés">{cells.followers}</td>
      <td data-label="Audience lue">
        <strong>{cells.peak}</strong>
      </td>
      <td data-label="En jeu">{cells.money}</td>
      <td className="end">
        <button
          type="button"
          className={`small${cells.main ? "" : " secondary"}`}
          onClick={onOpen}
        >
          {cells.action}
        </button>
      </td>
    </tr>
  );

  if (w.kind === "audience") {
    const s = w.session;
    return row({
      title: s.live.title,
      detail: [
        s.creator?.firstName,
        `@${s.tiktokUsername}`,
        s.startedAt && day(s.startedAt),
      ]
        .filter(Boolean)
        .join(" · "),
      shop: s.live.seller.shop?.name ?? s.live.seller.firstName ?? "–",
      state: <span className="pill refused">Audience à contrôler</span>,
      followers: s.followers === null ? "–" : count(s.followers),
      peak: s.peakViewers ? count(s.peakViewers) : "pas lue",
      money:
        s.live.mode === "BOOKING"
          ? formatFcfa(s.live.budget)
          : "le paiement du live",
      action: "Contrôler",
      main: true,
    });
  }
  const l = w.live;
  const peak = Math.max(0, ...l.sessions.map((s) => s.peakViewers));
  return row({
    title: l.title,
    detail: [
      l.endsAt
        ? `${day(l.startsAt)} au ${day(l.endsAt)}`
        : dayTime(l.startsAt),
      l.mode === "SELF"
        ? "live de la boutique"
        : l.mode === "BOOKING"
          ? "créateur réservé"
          : plural(l.slots, "créateur"),
      l.demo && "démo",
    ]
      .filter(Boolean)
      .join(" · "),
    shop: l.seller.shop?.name ?? nameOf(l.seller),
    state: (
      <span className={`pill ${LIVE_STATUS_TONES[l.status]}`}>
        {l.status === "PENDING_REVIEW" ? "Offre à valider" : LIVE_STATUS_LABELS[l.status]}
      </span>
    ),
    followers: "–",
    peak: peak ? count(peak) : "–",
    money: l.mode === "SELF" ? formatFcfa(l.serviceFee ?? 0) : formatFcfa(l.budget),
    action: l.status === "PENDING_REVIEW" ? "Voir l’offre" : "Voir",
  });
}

interface FileProps {
  canDecide: boolean;
  busy: boolean;
  error: string | null;
  act: (action: () => Promise<unknown>, done: string) => Promise<void>;
  onClose: () => void;
}

function Offer({
  live: l,
  canDecide,
  busy,
  error,
  act,
  onClose,
}: FileProps & { live: StaffLiveRow }) {
  const { ask, dialog } = useAsk();
  const waiting = l.status === "PENDING_REVIEW";
  const running = l.status === "ACTIVE" || l.status === "PENDING_PAYMENT";

  async function refuse() {
    const reason = await ask({
      title: waiting ? "Refuser cette offre ?" : "Arrêter cette offre ?",
      text: "L’argent qui n’est pas encore dû aux créateurs revient à la boutique.",
      action: waiting ? "Refuser" : "Arrêter",
      danger: true,
      reason: { label: "Raison, lue par la boutique" },
    });
    if (!reason) return;
    void act(
      () =>
        waiting
          ? staffLiveApi.review(l.id, "REJECTED", reason)
          : staffLiveApi.cancel(l.id, reason),
      waiting ? "Offre refusée" : "Offre arrêtée",
    );
  }

  return (
    <Modal title={l.title} onClose={onClose}>
      <div className="stack">
        {dialog}
        <span className={`pill ${LIVE_STATUS_TONES[l.status]}`}>
          {LIVE_STATUS_LABELS[l.status]}
        </span>
        {l.statusReason && <p className="note pending">{l.statusReason}</p>}
        <Facts
          lines={[
            ["Boutique", l.seller.shop?.name ?? nameOf(l.seller)],
            ["Contact", `${contactOf(l.seller)} · ${countryName(l.seller.country)}`],
            ["WhatsApp des acheteurs", l.whatsapp],
            [
              "Quand",
              l.endsAt
                ? `${dayTime(l.startsAt)} au ${dayTime(l.endsAt)}`
                : dayTime(l.startsAt),
            ],
            [
              "Qui présente",
              l.mode === "SELF"
                ? "la boutique elle-même"
                : l.mode === "BOOKING"
                  ? "un créateur réservé"
                  : plural(l.slots, "créateur"),
            ],
            ["Pays", l.countries.map(countryName).join(", ")],
            [
              "Budget",
              l.mode === "SELF"
                ? `${formatFcfa(l.serviceFee ?? 0)} de forfait`
                : formatFcfa(l.budget),
            ],
            ["Payé aux créateurs", l.spent > 0 && formatFcfa(l.spent)],
            ["Rendu à la boutique", l.refunded > 0 && formatFcfa(l.refunded)],
            [
              "Résultat",
              l._count.comments + l._count.leads > 0 &&
                `${plural(l._count.comments, "commentaire")}, ${plural(l._count.leads, "intéressé")}`,
            ],
          ]}
        />
        {l.mode !== "SELF" && l.sessions.length > 0 && (
          <ul className="list">
            {l.sessions.map((s) => (
              <li key={s.id} className="list-row">
                <div className="list-text">
                  <strong>@{s.tiktokUsername}</strong>
                  <span>
                    {[
                      SESSION_STATUS_LABELS[s.status],
                      s.status === "ENDED" && `${count(s.peakViewers)} spectateurs`,
                      s.status === "ENDED" && PAYOUT_LABELS[s.payout],
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>
                {s.earned > 0 && <strong>{formatFcfa(s.earned)}</strong>}
              </li>
            ))}
          </ul>
        )}
        {error && (
          <p className="note refused" role="alert">
            {error}
          </p>
        )}
        {canDecide && waiting && (
          <div className="modal-actions">
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={refuse}
            >
              Refuser
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act(() => staffLiveApi.review(l.id, "ACTIVE"), "Offre validée")
              }
            >
              Valider
            </button>
          </div>
        )}
        {canDecide && running && (
          <button
            type="button"
            className="secondary danger-link"
            disabled={busy}
            onClick={refuse}
          >
            Arrêter l’offre
          </button>
        )}
      </div>
    </Modal>
  );
}

/** A creator's live whose audience looks strange, or could not be read. */
function Audience({
  session: s,
  canDecide,
  busy,
  error,
  act,
  onClose,
}: FileProps & { session: StaffLiveSession }) {
  // A booked live is paid on its duration, not on its audience.
  const booked = s.live.mode === "BOOKING";
  const lasted = minutes(s.startedAt, s.endedAt);
  const [value, setValue] = useState(String(booked ? lasted : s.peakViewers));
  const [reason, setReason] = useState("");
  const who = s.creator?.firstName ?? `@${s.tiktokUsername}`;

  function pay(e: FormEvent) {
    e.preventDefault();
    void act(
      () =>
        staffLiveApi.payout(s.id, {
          decision: "PAY",
          ...(booked
            ? { minutes: Number(value) }
            : { peakViewers: Number(value) }),
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        }),
      "Live payé",
    );
  }

  return (
    <Modal title={`Contrôler le live de ${who}`} onClose={onClose}>
      <form className="stack" onSubmit={pay}>
        {s.flag && <p className="note refused">{s.flag}</p>}
        <Facts
          lines={[
            ["Live", s.live.title],
            [
              "Créateur",
              s.creator ? (
                <Link href={`/staff/createurs/${s.creator.id}`}>
                  {who} · {countryName(s.creator.country)}
                </Link>
              ) : (
                `@${s.tiktokUsername}`
              ),
            ],
            ["Commencé", s.startedAt && dayTime(s.startedAt)],
            ["Durée lue", lasted > 0 && `${lasted} min`],
            ["Spectateurs au plus fort", count(s.peakViewers)],
            ["Abonnés", s.followers !== null && count(s.followers)],
            [
              "Durée réservée",
              booked &&
                s.live.endsAt &&
                `${minutes(s.live.startsAt, s.live.endsAt)} min · ${formatFcfa(s.live.budget)}`,
            ],
            [
              "Dernier signe de TikTok",
              booked && (s.lastSeenAt ? dayTime(s.lastSeenAt) : "aucun"),
            ],
          ]}
        />
        <a
          className="button small secondary"
          href={`https://www.tiktok.com/@${encodeURIComponent(s.tiktokUsername)}`}
          target="_blank"
          rel="noreferrer"
        >
          Ouvrir le profil TikTok
        </a>
        {canDecide ? (
          <>
            <label>
              {booked ? "Minutes à payer" : "Audience à payer"}
              <input
                type="number"
                min={0}
                inputMode="numeric"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                required
              />
            </label>
            <Reason
              label="Raison, obligatoire pour refuser"
              ideas={["Audience achetée", "Le live n’a pas eu lieu"]}
              value={reason}
              onChange={setReason}
            />
            {error && (
              <p className="note refused" role="alert">
                {error}
              </p>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="secondary danger-link"
                disabled={busy || reason.trim().length < 3}
                onClick={() =>
                  void act(
                    () =>
                      staffLiveApi.payout(s.id, {
                        decision: "REFUSE",
                        reason: reason.trim(),
                      }),
                    "Paiement refusé",
                  )
                }
              >
                Refuser
              </button>
              <button disabled={busy || value === ""}>Payer</button>
            </div>
          </>
        ) : (
          <p className="muted">Lecture seule pour ton rôle.</p>
        )}
      </form>
    </Modal>
  );
}

const rateList = () => staffLiveApi.rates().then((r) => r.rates);

function Rates({ canEdit }: { canEdit: boolean }) {
  const queue = useQueue<LiveRate>(rateList);
  const [editing, setEditing] = useState<LiveRate | null>(null);
  const save = useCallback(
    async (country: string, input: Parameters<typeof staffLiveApi.setRate>[1]) => {
      if (await queue.act(() => staffLiveApi.setRate(country, input))) {
        setEditing(null);
      }
    },
    [queue],
  );
  return (
    <section className="panel table-panel">
      <div className="panel-head">
        <h2>Tarifs par pays, en FCFA</h2>
      </div>
      <p className="muted">
        Pour 100 spectateurs au plus fort du live, la boutique paie le premier
        prix, le créateur reçoit le second, et l’écart revient à Viewzo.
      </p>
      {queue.error && (
        <p className="note refused" role="alert">
          {queue.error}
        </p>
      )}
      {!queue.items && !queue.error && <div className="skeleton" />}
      {!!queue.items && (
        <table className="lines">
          <thead>
            <tr>
              <th>Pays</th>
              <th>Boutique / 100</th>
              <th>Créateur / 100</th>
              <th>Forfait boutique seule</th>
              <th>Heure réservée</th>
              <th>Part Viewzo</th>
              {canEdit && (
                <th>
                  <span className="sr-only">Action</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {queue.items.map((r) => (
              <tr key={r.country}>
                <td>
                  <span>
                    <strong>{countryName(r.country)}</strong>
                    {!r.custom && (
                      <small className="muted under">tarif de base</small>
                    )}
                  </span>
                </td>
                <td data-label="Boutique / 100">{count(r.advertiserPer100)}</td>
                <td data-label="Créateur / 100">{count(r.creatorPer100)}</td>
                <td data-label="Forfait boutique seule">{count(r.selfFee)}</td>
                <td data-label="Heure réservée">
                  {count(r.bookingMinRate)} à {count(r.bookingMaxRate)}
                </td>
                <td data-label="Part Viewzo">{r.bookingCommission} %</td>
                {canEdit && (
                  <td className="end">
                    <button
                      type="button"
                      className="small secondary"
                      onClick={() => setEditing(r)}
                    >
                      Modifier
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing && (
        <RateDialog
          rate={editing}
          busy={queue.busy}
          error={queue.error}
          onSave={(input) => void save(editing.country, input)}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  );
}

const RATE_FIELDS: [keyof Omit<LiveRate, "country" | "custom">, string, number, number?][] = [
  ["advertiserPer100", "La boutique paie, pour 100 spectateurs", 0],
  ["creatorPer100", "Le créateur reçoit, pour 100 spectateurs", 0],
  ["selfFee", "Forfait quand la boutique présente elle-même", 0],
  ["bookingMinRate", "Créateur réservé : prix minimum de l’heure", 500],
  ["bookingMaxRate", "Créateur réservé : prix maximum de l’heure", 500],
  ["bookingCommission", "Créateur réservé : part de Viewzo en %", 0, 50],
];

function RateDialog({
  rate,
  busy,
  error,
  onSave,
  onClose,
}: {
  rate: LiveRate;
  busy: boolean;
  error: string | null;
  onSave: (input: Omit<LiveRate, "country" | "custom">) => void;
  onClose: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries(RATE_FIELDS.map(([k]) => [k, String(rate[k])])),
  );
  return (
    <Modal title={`Tarifs · ${countryName(rate.country)}`} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({
            advertiserPer100: Number(values.advertiserPer100),
            creatorPer100: Number(values.creatorPer100),
            selfFee: Number(values.selfFee),
            bookingMinRate: Number(values.bookingMinRate),
            bookingMaxRate: Number(values.bookingMaxRate),
            bookingCommission: Number(values.bookingCommission),
          });
        }}
      >
        {RATE_FIELDS.map(([key, label, min, max]) => (
          <label key={key}>
            {label}
            <input
              type="number"
              inputMode="numeric"
              min={min}
              max={max}
              value={values[key]}
              onChange={(e) => setValues({ ...values, [key]: e.target.value })}
              required
            />
          </label>
        ))}
        {error && (
          <p className="note refused" role="alert">
            {error}
          </p>
        )}
        <button disabled={busy}>Enregistrer</button>
      </form>
    </Modal>
  );
}
