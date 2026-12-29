"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import {
  ClosedTask,
  creatorApi,
  CreatorTask,
  NETWORK_LABELS,
  SocialNetwork,
} from "@/lib/api";
import {
  accountLock,
  byGain,
  gain,
  Lock,
  needLock,
  TASK_LABELS,
  usualViews,
} from "@/lib/creator";
import { day, formatFcfa, plural, stop } from "@/lib/format";
import { GainBox } from "../_creator/gain-box";
import { useWork, Work } from "../_creator/use-creator";
import { useSession } from "../_shell/session";
import { CopyButton } from "../_ui/copy";
import { Filters } from "../_ui/filters";
import { PageHead } from "../_ui/page-head";
import { Empty } from "../_ui/parts";
import { BriefLines, Downloads, TaskThumb } from "../_ui/task";
import { LoadingCard } from "../loading-card";

type Line =
  | { open: true; task: CreatorTask }
  | { open: false; task: CreatorTask | ClosedTask; lock: Lock };

function linesOf({ tasks, closed, posts, accounts }: Work, sort: string): Line[] {
  const order = byGain(posts, accounts);
  const open = tasks
    .filter((t) => !t.locked)
    .sort(
      sort === "fin"
        ? (a, b) => a.campaign.endsAt.localeCompare(b.campaign.endsAt)
        : order,
    );
  return [
    ...open.map((task): Line => ({ open: true, task })),
    ...tasks
      .filter((t) => t.locked)
      .map((task): Line => ({
        open: false,
        task,
        lock: accountLock(task.network, accounts),
      })),
    ...closed.map((task): Line => ({
      open: false,
      task,
      lock: needLock(task, accounts),
    })),
  ];
}

// Choosing and accepting a task, from a computer too.
export default function TasksPage() {
  const router = useRouter();
  const query = useSearchParams();
  const { refreshUnread } = useSession();
  const { work, error, reload } = useWork();
  const [sort, setSort] = useState("gain");
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const network = query.get("reseau") as SocialNetwork | null;
  const chosen = query.get("tache");
  const lines = useMemo(() => (work ? linesOf(work, sort) : []), [work, sort]);

  function show(changes: Record<string, string | null>) {
    const next = new URLSearchParams(query);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setFailed(null);
    router.replace(next.size ? `/taches?${next}` : "/taches", { scroll: false });
  }

  async function accept(task: CreatorTask) {
    setBusy(true);
    setFailed(null);
    try {
      await creatorApi.accept(task.id);
      refreshUnread();
      router.push("/publications?acceptee=1");
    } catch (e) {
      setFailed((e as Error).message);
      setBusy(false);
      void reload();
    }
  }

  if (!work) return error ? <p className="error">{error}</p> : <LoadingCard />;

  const networks = [...new Set(lines.map((l) => l.task.network))];
  const shown = lines.filter((l) => !network || l.task.network === network);
  const open = lines.filter((l) => l.open).length;
  const shut = lines.length - open;

  return (
    <div className="page">
      <PageHead
        title="Tâches"
        hint={
          lines.length
            ? `${plural(open, "tâche ouverte", "tâches ouvertes")} pour tes comptes${
                shut ? `, ${shut} à débloquer` : ""
              }`
            : "Aucune tâche dans ton pays aujourd’hui"
        }
      >
        <Link className="button secondary small" href="/competences">
          Mes compétences
        </Link>
      </PageHead>

      {work.accounts.length === 0 && (
        <section className="panel">
          <Empty icon="at" title="Ajoute d’abord un compte">
            <p>
              Les marques choisissent des créateurs par réseau. Un seul compte
              suffit pour commencer.
            </p>
            <Link className="button" href="/comptes?ajouter=1">
              Ajouter mon compte
            </Link>
          </Empty>
        </section>
      )}

      {lines.length > 0 && (
        <div className="bar-row">
          <Filters
            label="Réseau"
            value={network ?? "ALL"}
            onChange={(n) => show({ reseau: n === "ALL" ? null : n, tache: null })}
            options={[
              { key: "ALL", label: "Toutes", count: lines.length },
              ...networks.map((n) => ({
                key: n as string,
                label: NETWORK_LABELS[n],
                count: lines.filter((l) => l.task.network === n).length,
              })),
            ]}
          />
          {open > 1 && (
            <label>
              Trier :
              <select value={sort} onChange={(e) => setSort(e.target.value)}>
                <option value="gain">gain estimé</option>
                <option value="fin">date de fin</option>
              </select>
            </label>
          )}
        </div>
      )}

      {lines.length === 0 && work.accounts.length > 0 && (
        <section className="panel">
          <Empty icon="megaphone" title="Aucune tâche aujourd’hui">
            <p>
              Tu reçois une notification dès qu’une marque cherche des créateurs
              comme toi.
            </p>
            <Link className="button secondary" href="/notifications">
              Régler mes notifications
            </Link>
          </Empty>
        </section>
      )}

      {shown.map((line) => {
        const { task } = line;
        const usual = usualViews(task.network, work.posts, work.accounts);
        const isOpen = line.open && chosen === task.id;
        const kind = TASK_LABELS[task.contentType];
        return (
          <article key={task.id} className="panel">
            <div className="task-line">
              <TaskThumb
                network={task.network}
                files={"files" in task.campaign ? task.campaign.files : []}
                closed={!line.open}
              />
              <div>
                <h2>{task.campaign.title}</h2>
                <p>
                  <span className="phone-only">
                    {NETWORK_LABELS[task.network]} ·{" "}
                  </span>
                  {line.open ? kind : `${kind} · Bloquée : ${lower(line.lock.reason)}`}
                </p>
              </div>
              <span className="pill">{NETWORK_LABELS[task.network]}</span>
              <span className="figure rate">
                <strong>{formatFcfa(task.creatorRatePer1000)}</strong>
                <span>pour 1 000 vues</span>
              </span>
              <span className="figure gain keep">
                {usual && line.open ? (
                  <strong className="money">
                    ≈ {formatFcfa(gain(usual.views, task.creatorRatePer1000))}
                  </strong>
                ) : (
                  <strong>Jusqu’au {day(task.campaign.endsAt)}</strong>
                )}
                <span>
                  {usual && line.open
                    ? `fin ${day(task.campaign.endsAt)}`
                    : "pour publier"}
                </span>
              </span>
              {line.open ? (
                <button
                  className={isOpen ? "secondary small" : "coral small"}
                  aria-expanded={isOpen}
                  onClick={() => show({ tache: isOpen ? null : task.id })}
                >
                  {isOpen ? "Fermer" : "Voir et accepter"}
                </button>
              ) : (
                <Link className="button secondary small" href={line.lock.href}>
                  {line.lock.action}
                </Link>
              )}
            </div>
            {isOpen && (
              <div className="task-open">
                <div>
                  <h3>Ce que la marque attend</h3>
                  <BriefLines brief={line.task.campaign} />
                  <div className="downloads">
                    <CopyButton text={line.task.campaign.hashtag}>
                      Copier {line.task.campaign.hashtag}
                    </CopyButton>
                    {line.task.campaign.caption && (
                      <CopyButton text={line.task.campaign.caption}>
                        Copier la légende
                      </CopyButton>
                    )}
                  </div>
                  <Downloads brief={line.task.campaign} />
                </div>
                <div>
                  <GainBox
                    rate={task.creatorRatePer1000}
                    network={task.network}
                    usual={usual}
                  />
                  {usual && (
                    <p className="hint">Point de départ : {usual.from}.</p>
                  )}
                  {failed && <p className="error" role="alert">{failed}</p>}
                  <button
                    className="coral"
                    disabled={busy}
                    onClick={() => accept(line.task)}
                  >
                    {busy ? "Un instant…" : "Accepter la tâche"}
                  </button>
                  <p className="hint">
                    À publier avant le {stop(day(task.campaign.endsAt))}
                  </p>
                </div>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
