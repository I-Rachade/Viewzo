"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { NETWORK_LABELS } from "@/lib/api";
import { isModuleOff, StaffQueue, staffBrandQueueApi } from "@/lib/brand-publish";
import { dayTime, plural } from "@/lib/format";
import { useRequireUser } from "../../../_shell/session";
import { Modal } from "../../../_ui/modal";
import { PageHead } from "../../../_ui/page-head";
import { Empty } from "../../../_ui/parts";
import { LoadingCard } from "../../../loading-card";

type Account = StaffQueue["toReassign"][number];

// Step 69 in the back-office: late posts, and accounts whose creator was
// removed after 72 h late. The team confirms the next creator, with a reason.
export default function BrandLatePage() {
  const user = useRequireUser();
  const [queue, setQueue] = useState<StaffQueue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [assigning, setAssigning] = useState<Account | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(
    () =>
      staffBrandQueueApi
        .queue()
        .then(setQueue, (e) => setError(isModuleOff(e) ? "Le module Comptes marque est éteint." : (e as Error).message)),
    [],
  );
  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  if (error) {
    return (
      <div className="page">
        <PageHead title="Comptes marque · retards" />
        <section className="panel">
          <Empty icon="at" title={error} />
        </section>
      </div>
    );
  }
  if (!queue) return <LoadingCard />;

  return (
    <div className="page">
      <PageHead
        title="Comptes marque · retards"
        hint={`${plural(queue.late.length, "publication")} en retard, ${plural(queue.toReassign.length, "compte")} à réattribuer`}
      />
      {done && <p className="note paid">{done}</p>}

      <section className="panel">
        <h2 className="panel-head">Comptes à réattribuer</h2>
        {queue.toReassign.length === 0 ? (
          <Empty icon="check" title="Aucun compte sans créateur" />
        ) : (
          <ul className="list">
            {queue.toReassign.map((a) => (
              <li key={a.id} className="list-row">
                <div className="list-text">
                  <strong>
                    @{a.handle ?? "compte"} · {NETWORK_LABELS[a.network]} · {a.city ?? a.country}
                  </strong>
                  <span>
                    {a.brand}
                    {a.previousCreator && ` · retiré à ${a.previousCreator.firstName ?? "un créateur"}`}
                    {a.removedAt && ` le ${dayTime(a.removedAt)}`}
                    {a.postsToRedo ? ` · ${plural(a.postsToRedo, "publication")} à refaire` : ""}
                  </span>
                </div>
                <button type="button" className="button small" onClick={() => setAssigning(a)}>
                  Confier à un créateur
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2 className="panel-head">Publications en retard</h2>
        {queue.late.length === 0 ? (
          <Empty icon="check" title="Aucune publication en retard" />
        ) : (
          <ul className="list">
            {queue.late.map((p) => (
              <li key={p.id} className="list-row">
                <div className="list-text">
                  <strong>
                    @{p.account.handle ?? "compte"} · {p.account.order.brandName}
                  </strong>
                  <span>
                    Fenêtre finie le {dayTime(p.windowEnd)}
                    {p.creator && ` · `}
                    {p.creator && <Link href={`/staff/createurs/${p.creator.id}`}>{p.creator.firstName ?? "créateur"}</Link>}
                    {p.remindedWaAt ? " · dernier rappel envoyé" : ""}
                  </span>
                </div>
                <span className="pill pending">En retard</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {assigning && (
        <Assign
          account={assigning}
          onClose={() => setAssigning(null)}
          onDone={(n) => {
            setAssigning(null);
            setDone(`Compte confié. ${plural(n, "publication remise", "publications remises")} en file.`);
            void load();
          }}
        />
      )}
    </div>
  );
}

function Assign({ account, onClose, onDone }: { account: Account; onClose: () => void; onDone: (requeued: number) => void }) {
  const [creatorId, setCreatorId] = useState("");
  const [reason, setReason] = useState("");
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setFailed(null);
    try {
      const r = await staffBrandQueueApi.assign(account.id, creatorId.trim(), reason.trim());
      onDone(r.requeued);
    } catch (e) {
      setFailed((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal title={`Confier @${account.handle ?? "compte"}`} onClose={onClose}>
      <div className="stack">
        <label>
          Identifiant du créateur
          <input value={creatorId} placeholder="Copié depuis sa fiche créateur" onChange={(e) => setCreatorId(e.target.value)} />
        </label>
        <p className="hint">
          Il doit avoir un profil créateur, pas déjà un compte de cette marque, et pas plus de comptes marque sur ce réseau que le réglage du pays.
        </p>
        <label>
          Raison de ta décision
          <textarea rows={3} maxLength={500} value={reason} placeholder="Créatrice fiable de la même ville" onChange={(e) => setReason(e.target.value)} />
        </label>
        {failed && <p className="error">{failed}</p>}
        <div className="modal-actions">
          <button type="button" className="button" disabled={busy || !creatorId.trim() || !reason.trim()} onClick={save}>
            Confier
          </button>
        </div>
      </div>
    </Modal>
  );
}
