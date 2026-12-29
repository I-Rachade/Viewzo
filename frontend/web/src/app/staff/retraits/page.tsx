"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import {
  contactOf,
  formatFcfa,
  nameOf,
  PAYMENT_STATUS_LABELS,
  staffApi,
  StaffWithdrawal,
  WithdrawalView,
} from "@/lib/api";
import { downloadCsv } from "@/lib/csv";
import { count, dayTime, nearDay, plural } from "@/lib/format";
import { Filters } from "../../_ui/filters";
import { PageHead } from "../../_ui/page-head";
import { Empty, Row } from "../../_ui/parts";
import { countryName } from "../../country-select";
import { LoadingCard } from "../../loading-card";
import { Toast } from "../../toast";
import { useAsk } from "../_sections/ask";
import { Facts, Initials, Passed } from "../_sections/parts";
import { MonthPicker } from "../_sections/month";
import { useQueue } from "../_sections/use-queue";
import { useMember } from "../_sections/use-staff";

const waitingList = () => staffApi.withdrawals("REQUESTED");
const stuckList = () => staffApi.withdrawals("PROCESSING");

const sum = (list: StaffWithdrawal[]) =>
  list.reduce((total, w) => total + w.amount, 0);
/** Every check passed: it can leave with others. */
const clean = (w: StaffWithdrawal) =>
  !!w.verifiedName &&
  w.nameMatches === true &&
  w.usualAmount !== false &&
  w.enoughBalance &&
  !w.openDisputes.length;

export default function WithdrawalsPage() {
  const me = useMember();
  if (!me) return <LoadingCard />;
  if (!me.pays) {
    return (
      <div className="page">
        <PageHead title="Retraits" />
        <section className="panel">
          <Empty icon="lock" title="Réservé à la finance">
            <p>Seuls les membres « Finance » et les super-admins envoient l’argent.</p>
          </Empty>
        </section>
      </div>
    );
  }
  return <Withdrawals selfId={me.id} refresh={me.refresh} />;
}

function Withdrawals({
  selfId,
  refresh,
}: {
  selfId: string;
  refresh: () => void;
}) {
  const [view, setView] = useState<"REQUESTED" | "DONE" | "REFUSED">("REQUESTED");
  const queue = useQueue(waitingList, refresh);
  const stuck = useQueue(stuckList, refresh);
  const [toast, setToast] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const all = queue.items;
  const held = all?.filter((w) => w.heldAt) ?? [];
  const toSend = all?.filter((w) => !w.heldAt) ?? [];

  return (
    <div className="page">
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
      <PageHead
        title="Retraits"
        hint={all ? `${count(toSend.length)} à envoyer · ${formatFcfa(sum(toSend))}` : undefined}
      >
        <button
          type="button"
          className="small secondary"
          onClick={() => setExporting(true)}
        >
          Exporter le mois
        </button>
      </PageHead>
      {exporting && (
        <MonthPicker
          title="Exporter les retraits"
          onClose={() => setExporting(false)}
          onPick={exportMonth}
        />
      )}
      <Filters
        label="Retraits affichés"
        value={view}
        onChange={setView}
        options={[
          { key: "REQUESTED", label: "À envoyer", count: all ? toSend.length : undefined },
          { key: "DONE", label: "Envoyés" },
          { key: "REFUSED", label: "Refusés" },
        ]}
      />
      {(queue.error || stuck.error) && (
        <p className="note refused" role="alert">
          {queue.error ?? stuck.error}
        </p>
      )}
      {view !== "REQUESTED" ? (
        <History key={view} view={view} />
      ) : !all ? (
        <div className="skeleton" />
      ) : (
        <div className="split">
          <div className="col">
            {!toSend.length && (
              <section className="panel">
                <Empty icon="card" title="Aucun retrait à envoyer">
                  <p>Les demandes des créateurs et des boutiques arrivent ici.</p>
                </Empty>
              </section>
            )}
            {toSend.map((w) => (
              <WithdrawalFile
                key={w.id}
                withdrawal={w}
                selfId={selfId}
                busy={queue.busy}
                act={queue.act}
                say={setToast}
              />
            ))}
            {held.length > 0 && <h2 className="section-title">En attente</h2>}
            {held.map((w) => (
              <WithdrawalFile
                key={w.id}
                withdrawal={w}
                selfId={selfId}
                busy={queue.busy}
                act={queue.act}
                say={setToast}
              />
            ))}
            {!!stuck.items?.length && (
              <Stuck queue={stuck} items={stuck.items} />
            )}
          </div>
          <div className="col">
            <Group
              list={toSend}
              selfId={selfId}
              busy={queue.busy}
              act={queue.act}
              say={setToast}
            />
            <LastSent />
          </div>
        </div>
      )}
    </div>
  );
}

async function exportMonth(month: string) {
  const [sent, refused] = await Promise.all([
    staffApi.withdrawals("DONE", month),
    staffApi.withdrawals("REFUSED", month),
  ]);
  downloadCsv(`viewzo-retraits-${month}`, [
    [
      "Référence",
      "Demandé le",
      "Clos le",
      "Personne",
      "Bénéficiaire",
      "Numéro",
      "Opérateur",
      "Montant (FCFA)",
      "État",
      "Motif",
      "Décidé par",
    ],
    ...[...sent, ...refused].map((w) => [
      w.reference,
      dayTime(w.createdAt),
      w.completedAt ? dayTime(w.completedAt) : "",
      nameOf(w.user),
      w.beneficiaryName ?? "",
      w.phone ?? "",
      w.operator ?? "",
      w.amount,
      PAYMENT_STATUS_LABELS[w.status],
      w.failureReason ?? "",
      w.reviewedBy ?? "",
    ]),
  ]);
}

type Act = (action: () => Promise<unknown>) => Promise<boolean>;

function WithdrawalFile({
  withdrawal: w,
  selfId,
  busy,
  act,
  say,
}: {
  withdrawal: StaffWithdrawal;
  selfId: string;
  busy: boolean;
  act: Act;
  say: (text: string) => void;
}) {
  const { ask, dialog } = useAsk();
  const mine = w.firstApprovedById === selfId;
  const name = w.verifiedName ?? w.beneficiaryName ?? nameOf(w.user);
  const amount = formatFcfa(w.amount);
  const first = w.needsSecondApproval && !w.firstApprovedById;

  async function send() {
    const go = await ask({
      title: first ? `Préparer ${amount} ?` : `Envoyer ${amount} ?`,
      text: (
        <>
          {w.beneficiaryName} · {w.phone}
          {w.operator && ` · ${w.operator}`}.{" "}
          {first
            ? "Gros montant : un deuxième membre de la finance doit l’envoyer."
            : "L’argent part tout de suite, il ne peut pas être repris."}
        </>
      ),
      action: first ? "Préparer" : `Envoyer ${amount}`,
    });
    if (go === null) return;
    const done = await act(() =>
      staffApi.reviewWithdrawal(w.id, { decision: "APPROVE" }),
    );
    if (done) say(first ? "Retrait préparé" : "Retrait envoyé");
  }

  async function hold() {
    const reason = await ask({
      title: "Mettre ce retrait en attente ?",
      text: "L’argent reste réservé à la personne. Elle est prévenue.",
      action: "Mettre en attente",
      reason: {
        label: "Raison, lue par la personne",
        ideas: ["Nous vérifions ton numéro", "Un litige est en cours"],
      },
    });
    if (reason && (await act(() => staffApi.holdWithdrawal(w.id, true, reason)))) {
      say("Retrait en attente");
    }
  }

  async function refuse() {
    const reason = await ask({
      title: "Refuser ce retrait ?",
      text: `Les ${amount} reviennent sur le solde de la personne.`,
      action: "Refuser",
      danger: true,
      reason: {
        label: "Motif, lu par la personne",
        ideas: ["Le nom n’est pas celui de ta pièce", "Numéro invalide"],
      },
    });
    if (
      reason &&
      (await act(() =>
        staffApi.reviewWithdrawal(w.id, { decision: "REJECT", reason }),
      ))
    ) {
      say("Retrait refusé");
    }
  }

  return (
    <section className="panel file">
      {dialog}
      <div className="payout-head">
        <Initials name={name} />
        <div>
          <h2>
            <Link href={`/staff/createurs/${w.userId}`}>{name}</Link>
          </h2>
          <p className="muted">
            {[w.operator, w.phone, `demandé ${nearDay(w.createdAt)}`]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <strong className="big">{amount}</strong>
      </div>
      <ul className="passed">
        <Passed ok={w.nameMatches === true}>Même nom que la pièce d’identité</Passed>
        <Passed ok={!!w.verifiedName}>Identité vérifiée</Passed>
        <Passed ok={w.usualAmount !== false}>
          {w.usualAmount === null ? "Premier retrait" : "Montant habituel"}
        </Passed>
        <Passed ok={w.enoughBalance}>Solde suffisant</Passed>
      </ul>
      {w.verifiedName && w.nameMatches === false && (
        <p className="note refused">
          <b>Deux noms différents.</b> Pièce : {w.verifiedName}. Mobile Money :{" "}
          {w.beneficiaryName}.
        </p>
      )}
      {w.openDisputes.length > 0 && (
        <p className="note pending">
          <b>Un litige est ouvert sur {w.openDisputes.join(", ")}.</b> L’argent
          gelé n’est pas compris dans ce retrait.
        </p>
      )}
      {w.firstApprovedById && (
        <p className="note">
          <b>Préparé par {mine ? "toi" : w.firstApprovedBy}.</b>{" "}
          {mine
            ? "Un autre membre de la finance doit l’envoyer."
            : "Ta validation envoie l’argent."}
        </p>
      )}
      {w.heldAt && (
        <p className="note pending">
          <b>En attente depuis {nearDay(w.heldAt)} :</b> {w.holdReason}
        </p>
      )}
      <Facts
        lines={[
          ["Compte", `${contactOf(w.user)} · ${countryName(w.user.country)}`],
          ["Déjà envoyés", w.sentBefore ? plural(w.sentBefore, "retrait") : "aucun"],
          ["Référence", w.reference],
        ]}
      />
      <hr />
      <div className="file-actions">
        {w.heldAt ? (
          <button
            type="button"
            className="small"
            disabled={busy}
            onClick={async () => {
              if (await act(() => staffApi.holdWithdrawal(w.id, false))) {
                say("Retrait remis dans la file");
              }
            }}
          >
            Remettre dans la file
          </button>
        ) : (
          <>
            <button
              type="button"
              className="small"
              disabled={busy || mine}
              onClick={send}
            >
              {first ? "Préparer (1 sur 2)" : `Envoyer ${amount}`}
            </button>
            <button
              type="button"
              className="small secondary"
              disabled={busy}
              onClick={hold}
            >
              Mettre en attente
            </button>
          </>
        )}
        <button
          type="button"
          className="link danger-link"
          disabled={busy}
          onClick={refuse}
        >
          Refuser
        </button>
      </div>
    </section>
  );
}

const GROUP_MAX = 20;

/** Withdrawals without an alert leave together, on two people's word. */
function Group({
  list,
  selfId,
  busy,
  act,
  say,
}: {
  list: StaffWithdrawal[];
  selfId: string;
  busy: boolean;
  act: Act;
  say: (text: string) => void;
}) {
  const { ask, dialog } = useAsk();
  const [failed, setFailed] = useState<string[]>([]);
  const ready = list.filter(clean);
  const toPrepare = ready.filter((w) => !w.firstApprovedById).slice(0, GROUP_MAX);
  const toSend = ready
    .filter((w) => w.firstApprovedById && w.firstApprovedById !== selfId)
    .slice(0, GROUP_MAX);
  const mine = ready.filter((w) => w.firstApprovedById === selfId);

  async function run(step: "PREPARE" | "SEND", group: StaffWithdrawal[]) {
    const n = plural(group.length, "retrait");
    const go = await ask({
      title: step === "PREPARE" ? `Préparer ${n} ?` : `Envoyer ${n} ?`,
      text:
        step === "PREPARE"
          ? `${formatFcfa(sum(group))} en tout. Rien ne part avant l’accord d’une deuxième personne.`
          : `${formatFcfa(sum(group))} en tout. L’argent part tout de suite, il ne peut pas être repris.`,
      action: step === "PREPARE" ? "Préparer" : `Envoyer ${formatFcfa(sum(group))}`,
    });
    if (go === null) return;
    setFailed([]);
    await act(async () => {
      const res = await staffApi.groupWithdrawals(
        step,
        group.map((w) => w.id),
      );
      setFailed(
        res.failed.map(
          (f) =>
            `${nameOf(group.find((w) => w.id === f.id)!.user)} : ${f.message}`,
        ),
      );
      if (res.done.length) {
        const done = plural(res.done.length, "retrait");
        const s = res.done.length > 1 ? "s" : "";
        say(`${done} ${step === "PREPARE" ? `préparé${s}` : `envoyé${s}`}`);
      }
    });
  }

  return (
    <section className="panel">
      {dialog}
      <h2>Envoi groupé</h2>
      <p className="muted">
        Les retraits sans alerte partent ensemble, après l’accord d’une deuxième
        personne.
      </p>
      {toSend.length > 0 && (
        <button
          type="button"
          disabled={busy}
          onClick={() => run("SEND", toSend)}
        >
          Envoyer {plural(toSend.length, "retrait préparé", "retraits préparés")}
        </button>
      )}
      <button
        type="button"
        className="secondary"
        disabled={busy || !toPrepare.length}
        onClick={() => run("PREPARE", toPrepare)}
      >
        {toPrepare.length
          ? `Préparer ${plural(toPrepare.length, "retrait")} · ${formatFcfa(sum(toPrepare))}`
          : "Aucun retrait sans alerte"}
      </button>
      {mine.length > 0 && (
        <p className="muted">
          {plural(mine.length, "retrait préparé", "retraits préparés")} par toi :
          une autre personne de la finance doit envoyer.
        </p>
      )}
      {failed.length > 0 && (
        <ul className="note refused">
          {failed.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function StatePill({ withdrawal: w }: { withdrawal: StaffWithdrawal }) {
  return (
    <span
      className={`pill ${
        w.status === "SUCCEEDED"
          ? "paid"
          : w.status === "PROCESSING"
            ? "pending"
            : "refused"
      }`}
    >
      {w.status === "SUCCEEDED"
        ? "Reçu"
        : w.status === "PROCESSING"
          ? "En route"
          : PAYMENT_STATUS_LABELS[w.status]}
    </span>
  );
}

const doneList = () => staffApi.withdrawals("DONE");

function LastSent() {
  const { items } = useQueue(doneList);
  if (!items) return null;
  return (
    <section className="panel">
      <h2>Derniers envois</h2>
      {items.length ? (
        <ul className="list">
          {items.slice(0, 5).map((w) => (
            <Row
              key={w.id}
              icon="card"
              tone={w.status === "SUCCEEDED" ? "paid" : "pending"}
              title={w.verifiedName ?? nameOf(w.user)}
              detail={`${formatFcfa(w.amount)} · ${nearDay(w.completedAt ?? w.createdAt)}`}
            >
              <StatePill withdrawal={w} />
            </Row>
          ))}
        </ul>
      ) : (
        <p className="muted">Aucun envoi pour le moment.</p>
      )}
    </section>
  );
}

function History({ view }: { view: Extract<WithdrawalView, "DONE" | "REFUSED"> }) {
  const load = useCallback(() => staffApi.withdrawals(view), [view]);
  const { items, error } = useQueue(load);
  if (error) return <p className="note refused">{error}</p>;
  if (!items) return <div className="skeleton" />;
  if (!items.length) {
    return (
      <section className="panel">
        <Empty
          icon="card"
          title={view === "DONE" ? "Aucun retrait envoyé" : "Aucun retrait refusé"}
        />
      </section>
    );
  }
  return (
    <section className="panel table-panel">
      <table className="lines">
        <thead>
          <tr>
            <th>Personne</th>
            <th>Vers</th>
            <th>Date</th>
            <th>Montant</th>
            <th>Par</th>
            <th>État</th>
          </tr>
        </thead>
        <tbody>
          {items.map((w) => (
            <tr key={w.id}>
              <td>
                <strong>{w.verifiedName ?? nameOf(w.user)}</strong>
              </td>
              <td data-label="Vers">
                {[w.operator, w.phone].filter(Boolean).join(" · ")}
              </td>
              <td data-label="Date">{dayTime(w.completedAt ?? w.createdAt)}</td>
              <td data-label="Montant">
                <strong>{formatFcfa(w.amount)}</strong>
              </td>
              <td data-label="Par">{w.reviewedBy ?? "–"}</td>
              <td data-label="État">
                <span>
                  <StatePill withdrawal={w} />
                  {w.failureReason && (
                    <small className="muted under">{w.failureReason}</small>
                  )}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Sent, but the operator never said whether it arrived. */
function Stuck({
  queue,
  items,
}: {
  queue: { busy: boolean; act: Act };
  items: StaffWithdrawal[];
}) {
  const { ask, dialog } = useAsk();
  async function close(w: StaffWithdrawal, outcome: "SUCCEEDED" | "FAILED") {
    const reason = await ask({
      title:
        outcome === "SUCCEEDED"
          ? `${formatFcfa(w.amount)} bien arrivés ?`
          : "Le retrait a échoué ?",
      text:
        outcome === "SUCCEEDED"
          ? `Confirme seulement si tu l’as vu chez l’opérateur, pour ${w.beneficiaryName}.`
          : "L’argent revient sur le solde de la personne. Vérifie d’abord chez l’opérateur, pour ne jamais payer deux fois.",
      action: outcome === "SUCCEEDED" ? "Confirmer" : "Rendre l’argent",
      danger: outcome === "FAILED",
      reason: { label: "Ce que tu as vu chez l’opérateur" },
    });
    if (reason) {
      void queue.act(() => staffApi.resolveWithdrawal(w.id, { outcome, reason }));
    }
  }
  return (
    <section className="panel alert">
      {dialog}
      <h2>À vérifier chez l’opérateur</h2>
      <p className="muted">
        Ces envois attendent encore la réponse de l’opérateur.
      </p>
      <ul className="list">
        {items.map((w) => (
          <Row
            key={w.id}
            icon="clock"
            tone="pending"
            title={`${formatFcfa(w.amount)} · ${w.beneficiaryName}`}
            detail={[w.phone, w.reference, nearDay(w.createdAt), w.failureReason]
              .filter(Boolean)
              .join(" · ")}
          >
            <span className="line-actions">
              <button
                type="button"
                className="small secondary"
                disabled={queue.busy}
                onClick={() => close(w, "SUCCEEDED")}
              >
                Reçu
              </button>
              <button
                type="button"
                className="small secondary"
                disabled={queue.busy}
                onClick={() => close(w, "FAILED")}
              >
                Échec
              </button>
            </span>
          </Row>
        ))}
      </ul>
    </section>
  );
}

