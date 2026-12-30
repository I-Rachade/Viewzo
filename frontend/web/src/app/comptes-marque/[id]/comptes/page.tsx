"use client";

import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { NETWORK_LABELS } from "@/lib/api";
import { ACCOUNT_LABELS, brandQueueApi, BulkAction, isModuleOff, OrderAccount } from "@/lib/brand-publish";
import { plural } from "@/lib/format";
import { useRequireUser } from "../../../_shell/session";
import { Empty } from "../../../_ui/parts";
import { LoadingCard } from "../../../loading-card";
import { BrandNav, OFF, Unavailable } from "../brand-nav";

const TONE: Partial<Record<OrderAccount["status"], string>> = {
  ACTIVE: "paid",
  PAUSED: "pending",
  FRAGILE: "pending",
  REPLACED: "refused",
  CLOSED: "neutral",
};

// Step 67, inspired by Mixpost: tick several accounts and act on all of them.
export default function AccountsPage() {
  const user = useRequireUser();
  const router = useRouter();
  const { id: orderId } = useParams<{ id: string }>();
  const [accounts, setAccounts] = useState<OrderAccount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<{ accountId: string; ok: boolean; message: string }[] | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () => brandQueueApi.accounts(orderId).then(setAccounts, (e) => setError(isModuleOff(e) ? OFF : (e as Error).message)),
    [orderId],
  );
  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  if (error) return <Unavailable message={error} />;
  if (!accounts) return <LoadingCard />;

  const toggle = (id: string) => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setChosen(next);
  };
  const all = accounts.length > 0 && chosen.size === accounts.length;

  async function run(action: BulkAction) {
    if (action === "CANCEL_UPCOMING" && !window.confirm("Retirer de la file les publications à venir de ces comptes ?")) return;
    setBusy(true);
    try {
      const r = await brandQueueApi.bulk(orderId, [...chosen], action);
      setResults(r.results);
      await load();
    } catch (e) {
      setResults([{ accountId: "", ok: false, message: (e as Error).message }]);
    } finally {
      setBusy(false);
    }
  }

  const handleOf = (id: string) => accounts.find((a) => a.id === id)?.handle ?? "compte";
  const active = accounts.filter((a) => a.status === "ACTIVE").length;

  return (
    <div className="page">
      <BrandNav orderId={orderId} title="Comptes" hint={`${plural(accounts.length, "compte")}, ${plural(active, "actif")}`} />

      {accounts.length === 0 ? (
        <section className="panel">
          <Empty icon="at" title="Aucun compte pour l’instant">
            <p>Les comptes apparaissent ici dès que les créateurs les ont ouverts.</p>
          </Empty>
        </section>
      ) : (
        <>
          <div className="bar-row">
            <span className="hint">{chosen.size ? plural(chosen.size, "compte choisi", "comptes choisis") : "Coche des comptes pour agir sur tous d’un coup"}</span>
            <div className="actions">
              <button type="button" className="button small" disabled={!chosen.size || busy} onClick={() => router.push(`/comptes-marque/${orderId}/calendrier?comptes=${[...chosen].join(",")}`)}>
                Planifier
              </button>
              <button type="button" className="button secondary small" disabled={!chosen.size || busy} onClick={() => run("PAUSE")}>
                Mettre en pause
              </button>
              <button type="button" className="button secondary small" disabled={!chosen.size || busy} onClick={() => run("RESUME")}>
                Reprendre
              </button>
              <button type="button" className="button secondary small danger-link" title="Annule les publications à venir des comptes cochés" disabled={!chosen.size || busy} onClick={() => run("CANCEL_UPCOMING")}>
                Vider la file
              </button>
            </div>
          </div>

          {results && (
            <ul className="list panel">
              {results.map((r, i) => (
                <li key={i} className="list-row">
                  <div className="list-text">
                    <strong>{r.accountId ? `@${handleOf(r.accountId)}` : "Action"}</strong>
                    <span>{r.message}</span>
                  </div>
                  <span className={`pill ${r.ok ? "paid" : "refused"}`}>{r.ok ? "Fait" : "Pas fait"}</span>
                </li>
              ))}
            </ul>
          )}

          <section className="panel table-panel">
            <div className="table-scroll">
              <table className="lines">
                <thead>
                  <tr>
                    <th>
                      <input type="checkbox" aria-label="Tous les comptes" checked={all} onChange={() => setChosen(all ? new Set() : new Set(accounts.map((a) => a.id)))} />
                    </th>
                    <th>Compte</th>
                    <th>Ville</th>
                    <th>État</th>
                    <th>Santé</th>
                    <th>À venir</th>
                  </tr>
                </thead>
                <tbody>
                  {accounts.map((a) => (
                    <tr key={a.id}>
                      <td>
                        <input type="checkbox" aria-label={`@${a.handle ?? "compte"}`} checked={chosen.has(a.id)} onChange={() => toggle(a.id)} />
                      </td>
                      <td>
                        <strong>@{a.handle ?? "en création"}</strong>
                        <br />
                        <small className="hint">{NETWORK_LABELS[a.network]}</small>
                      </td>
                      <td>{a.city ?? a.country}</td>
                      <td>
                        <span className={`pill ${TONE[a.status] ?? "neutral"}`}>{ACCOUNT_LABELS[a.status]}</span>
                        {a.status === "PAUSED" && a.pauseReason && <small className="hint"> {a.pausedByBrand ? "par toi" : a.pauseReason}</small>}
                        {!a.hasCreator && ["ACTIVE", "PAUSED", "FRAGILE"].includes(a.status) && <small className="hint"> · nouveau créateur en cours</small>}
                      </td>
                      <td>{a.health ?? "—"}</td>
                      <td>{a.upcoming}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
