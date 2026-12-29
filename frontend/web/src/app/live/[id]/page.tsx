"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  formatFcfa,
  LEAD_STATUS_LABELS,
  LIVE_STATUS_LABELS,
  LIVE_STATUS_TONES,
  LiveBoard,
  LiveCandidate,
  LiveLeadStatus,
  LiveSession,
  liveApi,
  PAYOUT_LABELS,
  SESSION_STATUS_LABELS,
  SESSION_STATUS_TONES,
} from "@/lib/api";
import { capital, count, day, nearDayTime, plural } from "@/lib/format";
import { Examples } from "../../boutique/lives";
import { countryName } from "../../country-select";
import { LoadingCard } from "../../loading-card";
import { Icon } from "../../_shell/icons";
import { useRequireUser } from "../../_shell/session";
import { useAsk } from "../../_ui/ask";
import { CopyButton } from "../../_ui/copy";
import { Menu } from "../../_ui/menu";
import { Modal } from "../../_ui/modal";
import { PageHead } from "../../_ui/page-head";
import { Empty, Kpi, Row } from "../../_ui/parts";
import {
  Comments,
  DirectMode,
  itemName,
  OnAir,
  POLL_MS,
  ProductList,
} from "../parts";
import { isUnavailable, UNAVAILABLE } from "../unavailable";
import styles from "../live.module.css";

type Act = (action: () => Promise<unknown>) => Promise<boolean>;

// The seller's live: payment, the creators selling it, and the buyers.
export default function LiveScreen() {
  const { id } = useParams<{ id: string }>();
  const user = useRequireUser();
  const [board, setBoard] = useState<LiveBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [off, setOff] = useState(false);
  const [busy, setBusy] = useState(false);
  // "Mode direct": one buyer at a time, full screen.
  const [direct, setDirect] = useState(false);
  const [adding, setAdding] = useState(false);
  const { ask, dialog } = useAsk();

  const reload = useCallback(
    () =>
      liveApi.board(id).then(setBoard, (e) => {
        if (isUnavailable(e)) setOff(true);
        else setError((e as Error).message);
      }),
    [id],
  );

  useEffect(() => {
    if (user) reload();
  }, [user, reload]);

  const running = board?.sessions.find((s) => s.status === "RUNNING");
  const isOn = !!running;
  useEffect(() => {
    if (!isOn) return;
    const timer = setInterval(reload, POLL_MS);
    return () => clearInterval(timer);
  }, [isOn, reload]);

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

  if (!user || (!board && !error && !off)) return <LoadingCard />;
  if (!board) {
    return (
      <div className="page">
        <PageHead title="Ventes en live" />
        <Empty icon="live" title={off ? UNAVAILABLE : (error ?? "")}>
          <Link className="button small" href={off ? "/dashboard" : "/live"}>
            {off ? "Retour à l’accueil" : "Mes lives"}
          </Link>
        </Empty>
      </div>
    );
  }

  const { live, stats, sessions } = board;
  const self = live.mode === "SELF";
  const booked = live.mode === "BOOKING";
  const closed = ["COMPLETED", "REJECTED", "CANCELLED"].includes(live.status);
  const own = self ? sessions[0] : undefined;
  const detached = own?.status === "RUNNING" && !own.running;
  const next = sessions
    .filter((s) => s.status === "ACCEPTED" && s.scheduledAt)
    .sort((a, b) => a.scheduledAt!.localeCompare(b.scheduledAt!))[0];

  async function stop() {
    const yes = await ask({
      title: "Terminer le live ?",
      text: "Viewzo arrête de lire les commentaires. Tes acheteurs restent ici.",
      action: "Terminer",
    });
    if (yes !== null && (await act(() => liveApi.stop(live.id)))) {
      setDirect(false);
    }
  }
  async function cancel() {
    const yes = await ask({
      title: booked ? "Annuler cette réservation ?" : "Annuler ce live ?",
      text: booked
        ? "C’est gratuit jusqu’à 24 heures avant, ou tant que le créateur n’a pas accepté. Après, la moitié du prix lui revient."
        : live.fundedAt
          ? "Le budget non dépensé revient sur ton solde."
          : "Rien n’a été payé.",
      action: booked ? "Annuler la réservation" : "Annuler le live",
      danger: true,
    });
    if (yes !== null) await act(() => liveApi.cancel(live.id));
  }

  const problem = (
    <>
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      {own?.sourceMessage && own.status !== "ENDED" && (
        <p
          className={`note ${own.sourceState === "error" ? "refused" : "pending"}`}
        >
          {own.sourceMessage}
        </p>
      )}
    </>
  );
  const resume = (
    <button
      className="coral"
      disabled={busy}
      onClick={() => act(() => liveApi.start(live.id))}
    >
      Reprendre la lecture
    </button>
  );

  if (direct && running) {
    return (
      <>
        <DirectMode
          title={live.title}
          session={running}
          leads={board.leads}
          products={board.products}
          stats={stats}
          note={problem}
          actions={
            <>
              <button className="secondary" onClick={() => setDirect(false)}>
                Tout voir
              </button>
              {detached && resume}
              {self && (
                <button className="secondary" disabled={busy} onClick={stop}>
                  Terminer
                </button>
              )}
            </>
          }
        />
        {dialog}
      </>
    );
  }

  return (
    <div className="page">
      <Link href="/live" className="back-link">
        <Icon name="back" size={18} />
        Ventes en live
      </Link>
      <PageHead
        title={
          <span className="with-pill">
            {live.title}
            {running ? (
              <OnAir since={running.startedAt} />
            ) : (
              <span className={`pill ${LIVE_STATUS_TONES[live.status]}`}>
                {LIVE_STATUS_LABELS[live.status]}
              </span>
            )}
          </span>
        }
        hint={[
          live.mode === "CREATORS"
            ? `${day(live.startsAt)} au ${live.endsAt ? day(live.endsAt) : "?"}`
            : capital(nearDayTime(live.startsAt)),
          !self && plural(live.slots, "créateur"),
          !self &&
            live.status !== "PENDING_PAYMENT" &&
            `${count(live.spent)} sur ${formatFcfa(live.budget)} dépensés`,
          live.refunded > 0 && `${formatFcfa(live.refunded)} remboursés`,
          live.demo && "essai",
        ]
          .filter(Boolean)
          .join(" · ")}
      >
        {running && (
          <button onClick={() => setDirect(true)}>Passer en mode direct</button>
        )}
        {detached && resume}
        {own?.status === "ACCEPTED" && (
          <button
            className="coral"
            disabled={busy}
            onClick={async () => {
              if (await act(() => liveApi.start(live.id))) setDirect(true);
            }}
          >
            Commencer le live
          </button>
        )}
        {(!closed || self) && (
          <Menu label="Autres actions">
            {running && (
              <button type="button" onClick={() => setAdding(true)}>
                Ajouter un acheteur
              </button>
            )}
            {own && running && (
              <button type="button" disabled={busy} onClick={stop}>
                Terminer le live
              </button>
            )}
            {!closed && !running && (
              <button
                type="button"
                className="danger-link"
                disabled={busy}
                onClick={cancel}
              >
                {booked ? "Annuler la réservation" : "Annuler le live"}
              </button>
            )}
            {live.whatsapp && (
              <CopyButton text={live.whatsapp} className="link">
                Copier le WhatsApp du live
              </CopyButton>
            )}
          </Menu>
        )}
      </PageHead>

      {live.statusReason && (
        <p className="note refused">{live.statusReason}</p>
      )}
      {problem}
      {live.status === "PENDING_PAYMENT" && (
        <section className="panel tint">
          <h2>Bloque {formatFcfa(live.budget)} pour lancer ce live</h2>
          <p>
            L’équipe vérifie, puis les créateurs acceptent. Chacun reçoit au
            plus {formatFcfa(Math.floor(live.budget / live.slots))}, selon ses
            spectateurs. Le reste revient sur ton solde.
          </p>
          <div className="actions">
            <button
              disabled={busy}
              onClick={() => act(() => liveApi.pay(live.id))}
            >
              Payer depuis mon solde
            </button>
            <Link className="button secondary" href="/portefeuille">
              Recharger
            </Link>
          </div>
        </section>
      )}
      {live.status === "PENDING_REVIEW" && (
        <p className="note pending">
          L’équipe Viewzo vérifie ton live avant de l’ouvrir aux créateurs.
        </p>
      )}
      {own?.status === "ACCEPTED" && !!live.serviceFee && (
        <p className="note">
          La lecture des commentaires coûte {formatFcfa(live.serviceFee)}, pris
          sur ton solde quand tu commences.
        </p>
      )}

      <div className="kpis">
        <Kpi dark label="Ventes prévues" value={formatFcfa(stats.forecast)} />
        <Kpi
          label="Acheteurs"
          value={count(stats.interested)}
          hint={`${count(stats.buyers)} avec un panier`}
        />
        <Kpi
          label="Payés"
          value={count(stats.paid)}
          hint="Tu l’indiques dans la liste"
        />
        <Kpi
          label={running ? "Spectateurs" : "Prochain live"}
          value={
            running
              ? count(running.viewers ?? 0)
              : next
                ? capital(nearDayTime(next.scheduledAt!))
                : "Aucun"
          }
          hint={
            running
              ? `${count(running.peakViewers)} au plus fort`
              : next?.creator?.firstName
                ? `avec ${next.creator.firstName}`
                : undefined
          }
        />
      </div>

      <div className={self ? "col" : "split wide-left"}>
        <Buyers board={board} busy={busy} act={act} />
        {!self && <Creators board={board} act={act} />}
      </div>
      <div className="split even">
        <ProductList products={board.products} />
        <Comments comments={board.comments} />
      </div>

      {adding && (
        <Modal title="Ajouter un acheteur" onClose={() => setAdding(false)}>
          <ManualLead
            board={board}
            busy={busy}
            act={act}
            onDone={() => setAdding(false)}
          />
        </Modal>
      )}
      {dialog}
    </div>
  );
}

// Every buyer the comments gave, with their cart and where the sale stands.
function Buyers({
  board,
  busy,
  act,
}: {
  board: LiveBoard;
  busy: boolean;
  act: Act;
}) {
  const [only, setOnly] = useState("");
  const started = board.sessions.filter((s) => s.startedAt);
  const handles = new Map(board.sessions.map((s) => [s.id, s.tiktokUsername]));
  const leads = only
    ? board.leads.filter((l) => l.sessionId === only)
    : board.leads;
  return (
    <section className="panel table-panel">
      <div className="panel-head">
        <h2>Acheteurs</h2>
        {started.length > 1 && (
          <select
            className="head-end"
            aria-label="Live"
            value={only}
            onChange={(e) => setOnly(e.target.value)}
          >
            <option value="">Tous les lives</option>
            {started.map((s) => (
              <option key={s.id} value={s.id}>
                @{s.tiktokUsername}
              </option>
            ))}
          </select>
        )}
      </div>
      {leads.length === 0 ? (
        <Empty icon="users" title="Aucun acheteur pour l’instant">
          <p>
            Pendant le live, chaque personne qui veut acheter apparaît ici avec
            un code. Elle t’écrit sur WhatsApp, tu livres et tu encaisses.
          </p>
        </Empty>
      ) : (
        <div className="table-scroll">
          <table className="lines">
            <thead>
              <tr>
                <th scope="col">Acheteur</th>
                <th scope="col">Panier</th>
                <th scope="col">Total</th>
                <th scope="col">État</th>
                <th scope="col">
                  <span className="sr-only">Réponse</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {leads.map((l) => (
                <tr key={l.id} className={styles.lead}>
                  <th scope="row">
                    {l.nickname}
                    <small className="under">
                      {l.code} ·{" "}
                      <a
                        href={`https://www.tiktok.com/@${l.tiktokUser}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        @{l.tiktokUser}
                      </a>
                      {started.length > 1 && !only
                        ? ` · live de @${handles.get(l.sessionId)}`
                        : ""}
                    </small>
                  </th>
                  <td data-label="Panier">
                    {l.items.length
                      ? l.items
                          .map((i) => `${i.quantity} × ${itemName(i)}`)
                          .join(", ")
                      : l.comment
                        ? `« ${l.comment} »`
                        : "Pas encore de panier"}
                  </td>
                  <td data-label="Total">
                    {l.total != null ? <b>{formatFcfa(l.total)}</b> : "à voir"}
                  </td>
                  <td data-label="État">
                    <select
                      aria-label={`État de la vente à ${l.nickname}`}
                      value={l.status}
                      disabled={busy}
                      onChange={(e) =>
                        act(() =>
                          liveApi.setLead(
                            board.live.id,
                            l.id,
                            e.target.value as LiveLeadStatus,
                          ),
                        )
                      }
                    >
                      {(
                        Object.keys(LEAD_STATUS_LABELS) as LiveLeadStatus[]
                      ).map((s) => (
                        <option key={s} value={s}>
                          {LEAD_STATUS_LABELS[s]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="end">
                    {l.reply && (
                      <CopyButton text={l.reply}>Copier la réponse</CopyButton>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {leads.length > 0 && (
        <p className="hint">
          Tu cherches quelqu’un sur WhatsApp ? Il t’écrit avec son code.
        </p>
      )}
    </section>
  );
}

/** What a creator's live is at, in a few words. */
function where(s: LiveSession) {
  if (s.status === "ENDED") {
    return `${plural(s.peakViewers, "spectateur")} au plus fort`;
  }
  if (s.status === "RUNNING") {
    return s.running
      ? plural(s.viewers ?? 0, "spectateur")
      : "lecture des commentaires coupée";
  }
  if (s.scheduledAt) return capital(nearDayTime(s.scheduledAt));
  return s.followers != null ? `${count(s.followers)} abonnés` : undefined;
}

// The creators who accepted or were invited, and who else to invite.
function Creators({ board, act }: { board: LiveBoard; act: Act }) {
  const { live, sessions } = board;
  const [inviting, setInviting] = useState(false);
  const taken = sessions.filter((s) =>
    ["INVITED", "ACCEPTED", "RUNNING", "ENDED"].includes(s.status),
  ).length;
  const canInvite = live.status === "ACTIVE" && taken < live.slots;
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Créateurs</h2>
        <span className="muted">
          {taken} sur {live.slots}
        </span>
      </div>
      {sessions.length === 0 && (
        <p className="muted">
          Ceux qui acceptent s’affichent ici, avec leur heure.
        </p>
      )}
      <ul className="list">
        {sessions.map((s) => (
          <Row
            key={s.id}
            icon="user"
            title={`${s.creator?.firstName ? `${s.creator.firstName} · ` : ""}@${s.tiktokUsername}`}
            detail={where(s)}
          >
            {s.status === "ENDED" ? (
              s.cost > 0 ? (
                <strong className={styles.price}>{formatFcfa(s.cost)}</strong>
              ) : (
                <span
                  className={`pill ${s.payout === "TO_REVIEW" ? "pending" : "neutral"}`}
                >
                  {s.payout === "TO_REVIEW"
                    ? "En contrôle"
                    : PAYOUT_LABELS[s.payout]}
                </span>
              )
            ) : (
              <span className={`pill ${SESSION_STATUS_TONES[s.status]}`}>
                {SESSION_STATUS_LABELS[s.status]}
              </span>
            )}
          </Row>
        ))}
      </ul>
      {canInvite && (
        <button className="secondary" onClick={() => setInviting(true)}>
          Inviter un créateur
        </button>
      )}
      {inviting && (
        <Modal title="Inviter un créateur" onClose={() => setInviting(false)}>
          <Invite
            live={live.id}
            onInvite={async (id) => {
              if (await act(() => liveApi.invite(live.id, id))) {
                setInviting(false);
              }
            }}
          />
        </Modal>
      )}
    </section>
  );
}

function Invite({
  live,
  onInvite,
}: {
  live: string;
  onInvite: (creatorId: string) => void;
}) {
  const [candidates, setCandidates] = useState<LiveCandidate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    liveApi
      .candidates(live)
      .then(setCandidates, (e) => setError((e as Error).message));
  }, [live]);
  if (error) return <p className="note refused">{error}</p>;
  if (!candidates) return <div className="skeleton" />;
  if (!candidates.length) {
    return <Empty icon="user" title="Aucun créateur libre pour l’instant" />;
  }
  return (
    <ul className="list">
      {candidates.map((c) => (
        <li key={c.id} className="list-row">
          <div className="list-text">
            <strong>
              {c.firstName ?? "Créateur"} · @{c.tiktokUsername}
            </strong>
            <span>
              {count(c.followers)} abonnés · {countryName(c.country)}
            </span>
            <Examples links={c.exampleLinks} />
          </div>
          <button className="small" onClick={() => onInvite(c.id)}>
            Inviter
          </button>
        </li>
      ))}
    </ul>
  );
}

// For a buyer the reading missed, e.g. one who asked in a private message.
function ManualLead({
  board,
  busy,
  act,
  onDone,
}: {
  board: LiveBoard;
  busy: boolean;
  act: Act;
  onDone: () => void;
}) {
  const live = board.sessions.filter((s) => s.status === "RUNNING");
  const [user, setUser] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState("1");

  async function submit(e: FormEvent) {
    e.preventDefault();
    const ok = await act(() =>
      liveApi.addLead(board.live.id, {
        tiktokUser: user,
        sessionId: sessionId || undefined,
        items: productId
          ? [{ productId, quantity: Number(quantity) || 1 }]
          : undefined,
      }),
    );
    if (ok) onDone();
  }

  return (
    <form className="stack" onSubmit={submit}>
      <p className="muted">
        Pour quelqu’un que la lecture des commentaires a manqué.
      </p>
      <label>
        Son compte TikTok
        <input
          value={user}
          onChange={(e) => setUser(e.target.value)}
          placeholder="@acheteur"
          pattern="@?[A-Za-z0-9._]{2,24}"
          required
        />
      </label>
      {live.length > 1 && (
        <label>
          Live
          <select
            value={sessionId}
            onChange={(e) => setSessionId(e.target.value)}
            required
          >
            <option value="">Choisir</option>
            {live.map((s) => (
              <option key={s.id} value={s.id}>
                @{s.tiktokUsername}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="fields two">
        <label>
          Produit
          <select
            value={productId}
            onChange={(e) => setProductId(e.target.value)}
          >
            <option value="">Aucun pour l’instant</option>
            {board.products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {formatFcfa(p.price)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Quantité
          <input
            inputMode="numeric"
            value={quantity}
            onChange={(e) =>
              setQuantity(e.target.value.replace(/\D/g, "").slice(0, 3))
            }
          />
        </label>
      </div>
      <button disabled={busy}>Ajouter</button>
    </form>
  );
}
