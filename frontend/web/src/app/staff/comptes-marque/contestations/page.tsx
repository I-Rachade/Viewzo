"use client";

import { useCallback, useEffect, useState } from "react";
import { BrandAppealStatus, brandAppealsApi, StaffBrandAppeal } from "@/lib/api";
import { isModuleOff } from "@/lib/brand-publish";
import { dayTime, plural } from "@/lib/format";
import { useRequireUser } from "../../../_shell/session";
import { Modal } from "../../../_ui/modal";
import { PageHead } from "../../../_ui/page-head";
import { Empty } from "../../../_ui/parts";
import { LoadingCard } from "../../../loading-card";

const TABS: { key: BrandAppealStatus; label: string }[] = [
  { key: "OPEN", label: "À trancher" },
  { key: "OVERTURNED", label: "Acceptées" },
  { key: "UPHELD", label: "Refus maintenus" },
];

// Contract, article 11: a creator contests a refusal within 7 days. Whoever
// refused cannot settle it; a second member of the team decides, with a reason.
export default function BrandAppealsPage() {
  const user = useRequireUser();
  const [status, setStatus] = useState<BrandAppealStatus>("OPEN");
  const [rows, setRows] = useState<StaffBrandAppeal[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<StaffBrandAppeal | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(
    () =>
      brandAppealsApi
        .staffList(status)
        .then(setRows, (e) => setError(isModuleOff(e) ? "Le module Comptes marque est éteint." : (e as Error).message)),
    [status],
  );
  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  if (error) {
    return (
      <div className="page">
        <PageHead title="Comptes marque · contestations" />
        <section className="panel">
          <Empty icon="at" title={error} />
        </section>
      </div>
    );
  }
  if (!rows) return <LoadingCard />;

  return (
    <div className="page">
      <PageHead
        title="Comptes marque · contestations"
        hint="Un créateur conteste un refus dans les 7 jours. Une autre personne que celle qui a refusé tranche."
      />
      <div className="filters" role="group" aria-label="État">
        {TABS.map((t) => (
          <button key={t.key} type="button" aria-pressed={status === t.key} onClick={() => (setRows(null), setStatus(t.key))}>
            {t.label}
          </button>
        ))}
      </div>
      {done && <p className="note paid">{done}</p>}
      <section className="panel">
        <h2 className="panel-head">{plural(rows.length, "contestation")}</h2>
        {rows.length === 0 ? (
          <Empty icon="check" title="Rien ici" />
        ) : (
          <ul className="list">
            {rows.map((a) => (
              <li key={a.id} className="list-row">
                <div className="list-text">
                  <strong>{a.label ?? (a.entity === "BrandPost" ? "Publication" : "Jour d’échauffement")}</strong>
                  <span>
                    Refus du {dayTime(a.contestedDecisionAt)}
                    {a.contestedReason ? ` : ${a.contestedReason}` : ""}
                  </span>
                  <span>
                    Le créateur, le {dayTime(a.createdAt)} : « {a.reason} »
                  </span>
                  {a.decisionReason && <span>Décision : {a.decisionReason}</span>}
                </div>
                {a.status === "OPEN" &&
                  (a.mine ? (
                    <small className="hint">Tu as pris ce refus : un autre membre tranche.</small>
                  ) : (
                    <button type="button" className="button small" onClick={() => setDeciding(a)}>
                      Trancher
                    </button>
                  ))}
              </li>
            ))}
          </ul>
        )}
      </section>
      {deciding && (
        <Decide
          appeal={deciding}
          onClose={() => setDeciding(null)}
          onDone={(text) => {
            setDeciding(null);
            setDone(text);
            void load();
          }}
        />
      )}
    </div>
  );
}

function Decide({ appeal, onClose, onDone }: { appeal: StaffBrandAppeal; onClose: () => void; onDone: (text: string) => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  async function save(overturn: boolean) {
    setBusy(true);
    setFailed(null);
    try {
      await brandAppealsApi.decide(appeal.id, overturn, reason.trim());
      onDone(
        overturn
          ? appeal.entity === "BrandPost"
            ? "Contestation acceptée : la publication repasse en vérification."
            : "Contestation acceptée : le jour d’échauffement compte."
          : "Refus maintenu. Le créateur est prévenu.",
      );
    } catch (e) {
      setFailed((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal title="Trancher la contestation" onClose={onClose}>
      <div className="stack">
        <p>« {appeal.reason} »</p>
        <label>
          Raison de ta décision, envoyée au créateur
          <textarea rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        {failed && <p className="error">{failed}</p>}
        <div className="modal-actions">
          <button type="button" className="button secondary" disabled={busy || reason.trim().length < 3} onClick={() => save(false)}>
            Maintenir le refus
          </button>
          <button type="button" className="button" disabled={busy || reason.trim().length < 3} onClick={() => save(true)}>
            Accepter
          </button>
        </div>
      </div>
    </Modal>
  );
}
