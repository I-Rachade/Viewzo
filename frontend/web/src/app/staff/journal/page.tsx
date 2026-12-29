"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { JournalEntry, JournalGroup, staffApi } from "@/lib/api";
import { downloadCsv } from "@/lib/csv";
import { dayTime } from "@/lib/format";
import { Filters } from "../../_ui/filters";
import { PageHead } from "../../_ui/page-head";
import { Empty } from "../../_ui/parts";
import { LoadingCard } from "../../loading-card";
import { useMember } from "../_sections/use-staff";

const GROUPS: { key: JournalGroup | "ALL"; label: string }[] = [
  { key: "ALL", label: "Tout" },
  { key: "MONEY", label: "Argent" },
  { key: "POSTS", label: "Publications" },
  { key: "CAMPAIGNS", label: "Campagnes" },
  { key: "PEOPLE", label: "Personnes" },
  { key: "MARKET", label: "Marché et lives" },
  { key: "SETTINGS", label: "Réglages" },
];
// Enough for a review, without reading the whole trail at once.
const EXPORT_MAX = 2000;

const who = (e: JournalEntry) => e.by ?? "Viewzo";

export default function JournalPage() {
  const me = useMember();
  if (!me) return <LoadingCard />;
  if (!me.admin) {
    return (
      <div className="page">
        <PageHead title="Journal" />
        <section className="panel">
          <Empty icon="lock" title="Réservé aux super-admins" />
        </section>
      </div>
    );
  }
  return <Journal />;
}

function Journal() {
  const [group, setGroup] = useState<JournalGroup | "ALL">("ALL");
  const [data, setData] = useState<{
    group: JournalGroup | "ALL";
    items: JournalEntry[];
    more: boolean;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const read = useCallback(
    (before?: string) =>
      staffApi.journal(group === "ALL" ? undefined : group, before),
    [group],
  );
  useEffect(() => {
    let stale = false;
    read().then(
      (r) => {
        if (!stale) setData({ group, ...r });
      },
      (e) => {
        if (!stale) setError((e as Error).message);
      },
    );
    return () => {
      stale = true;
    };
  }, [group, read]);

  const shown = data?.group === group ? data : null;

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const more = () =>
    run(async () => {
      if (!shown) return;
      const next = await read(shown.items.at(-1)?.at);
      setData({ group, more: next.more, items: [...shown.items, ...next.items] });
    });

  const save = () =>
    run(async () => {
      if (!shown) return;
      let { items, more } = shown;
      while (more && items.length < EXPORT_MAX) {
        const next = await read(items.at(-1)?.at);
        items = [...items, ...next.items];
        more = next.more;
      }
      downloadCsv("viewzo-journal", [
        ["Quand", "Qui", "Action", "Sur", "Raison"],
        ...items.map((e) => [dayTime(e.at), who(e), e.title, e.subject, e.reason ?? ""]),
      ]);
    });

  return (
    <div className="page">
      <PageHead title="Journal" hint="Qui a décidé quoi, et quand">
        <button
          type="button"
          className="small secondary"
          disabled={busy || !shown?.items.length}
          onClick={save}
        >
          Exporter
        </button>
      </PageHead>
      <Filters label="Actions affichées" value={group} onChange={setGroup} options={GROUPS} />
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      {!shown && !error && <div className="skeleton" />}
      {shown && !shown.items.length && (
        <section className="panel">
          <Empty icon="file" title="Rien ici pour le moment" />
        </section>
      )}
      {!!shown?.items.length && (
        <section className="panel table-panel">
          <table className="lines journal">
            <thead>
              <tr>
                <th>Quand</th>
                <th>Qui</th>
                <th>Action</th>
                <th>Sur</th>
              </tr>
            </thead>
            <tbody>
              {shown.items.map((e) => (
                <tr key={e.id}>
                  <td className="muted">{dayTime(e.at)}</td>
                  <td>
                    <strong>{who(e)}</strong>
                    {e.by && !e.byTeam && (
                      <small className="muted under">hors équipe</small>
                    )}
                  </td>
                  <td>
                    <span>
                      <span className={`dot-tone ${e.tone}`} aria-hidden="true" />
                      {e.title}
                    </span>
                  </td>
                  <td>
                    <span>
                      {e.link ? (
                        <Link href={e.link}>{e.subject || "Voir"}</Link>
                      ) : (
                        e.subject || "–"
                      )}
                      {e.reason && <small className="muted under">{e.reason}</small>}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {shown?.more && (
        <button type="button" className="secondary" disabled={busy} onClick={more}>
          Voir les précédentes
        </button>
      )}
    </div>
  );
}
