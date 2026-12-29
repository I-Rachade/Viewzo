"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  CreatorLiveBoard,
  creatorLiveApi,
  formatFcfa,
  PAYOUT_LABELS,
  SESSION_STATUS_LABELS,
  SESSION_STATUS_TONES,
} from "@/lib/api";
import { capital, count, dayTime, nearDayTime, plural } from "@/lib/format";
import { DirectMode, itemName, POLL_MS, ProductList } from "../../live/parts";
import { isUnavailable, UNAVAILABLE } from "../../live/unavailable";
import { LoadingCard } from "../../loading-card";
import { Icon } from "../../_shell/icons";
import { useRequireUser } from "../../_shell/session";
import { useAsk } from "../../_ui/ask";
import { PageHead } from "../../_ui/page-head";
import { Empty, Kpi, Row } from "../../_ui/parts";
import { Prepare } from "../prepare";

// A creator's own live: get ready, answer one buyer at a time, then the result.
export default function CreatorLiveScreen() {
  const { id } = useParams<{ id: string }>();
  const user = useRequireUser();
  const [board, setBoard] = useState<CreatorLiveBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [off, setOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const { ask, dialog } = useAsk();
  // When the board was last read, to know if the live may start yet.
  const [readAt, setReadAt] = useState(0);

  const reload = useCallback(
    () =>
      creatorLiveApi.board(id).then(
        (b) => {
          setBoard(b);
          setReadAt(Date.now());
        },
        (e) => {
          if (isUnavailable(e)) setOff(true);
          else setError((e as Error).message);
        },
      ),
    [id],
  );

  useEffect(() => {
    if (user) reload();
  }, [user, reload]);

  const running = board?.session.status === "RUNNING";
  const waiting = board?.session.status === "ACCEPTED";
  useEffect(() => {
    if (!running && !waiting) return;
    // Before the live, only to open the button when the hour comes.
    const timer = setInterval(reload, running ? POLL_MS : 60_000);
    return () => clearInterval(timer);
  }, [running, waiting, reload]);

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!user || (!board && !error && !off)) return <LoadingCard />;
  if (!board) {
    return (
      <div className="page">
        <PageHead title="Lives de vente" />
        <Empty icon="live" title={off ? UNAVAILABLE : (error ?? "")}>
          <Link className="button small" href="/lives">
            Mes lives
          </Link>
        </Empty>
      </div>
    );
  }

  const { live, session, stats } = board;
  const note = (
    <>
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      {session.sourceMessage && session.status !== "ENDED" && (
        <p
          className={`note ${session.sourceState === "error" ? "refused" : "pending"}`}
        >
          {session.sourceMessage}
        </p>
      )}
    </>
  );

  if (running) {
    const stop = async () => {
      const yes = await ask({
        title: "Terminer ton live ?",
        text: "Ton gain est calculé maintenant.",
        action: "Terminer",
      });
      if (yes !== null) await act(() => creatorLiveApi.stop(session.id));
    };
    return (
      <>
        <DirectMode
          title={live.title}
          session={session}
          leads={board.leads}
          products={board.products}
          stats={stats}
          note={note}
          actions={
            <>
              {!board.running && (
                <button
                  className="coral"
                  disabled={busy}
                  onClick={() => act(() => creatorLiveApi.start(session.id))}
                >
                  Reprendre la lecture
                </button>
              )}
              <button className="secondary" disabled={busy} onClick={stop}>
                Terminer
              </button>
            </>
          }
        />
        {dialog}
      </>
    );
  }

  const starts = session.scheduledAt ?? live.startsAt;
  const opensAt = new Date(new Date(live.startsAt).getTime() - 30 * 60_000);
  const early = readAt < opensAt.getTime();
  return (
    <div className="page">
      <Link href="/lives" className="back-link">
        <Icon name="back" size={18} />
        Lives de vente
      </Link>
      <PageHead
        title={
          <span className="with-pill">
            {live.title}
            <span className={`pill ${SESSION_STATUS_TONES[session.status]}`}>
              {SESSION_STATUS_LABELS[session.status]}
            </span>
          </span>
        }
        hint={[
          live.shop && `Pour ${live.shop}`,
          `@${session.tiktokUsername}`,
          session.startedAt
            ? dayTime(session.startedAt)
            : capital(nearDayTime(starts)),
        ]
          .filter(Boolean)
          .join(" · ")}
      />
      {note}
      {waiting && (
        <div className="split wide-left">
          <section className="panel stack">
            <h2>Avant le live</h2>
            <Prepare session={session.id} products={board.products.length} />
            <h2>À l’heure dite</h2>
            <ol className="steps-text">
              <li>Lance ton live sur TikTok.</li>
              <li>Reviens ici et appuie sur « Commencer ».</li>
              <li>
                Viewzo lit les commentaires et te dit quoi répondre à chaque
                acheteur.
              </li>
            </ol>
            <button
              className="coral"
              disabled={busy || early}
              onClick={() => act(() => creatorLiveApi.start(session.id))}
            >
              Commencer
            </button>
            {early && (
              <p className="hint">
                Le bouton s’ouvre {nearDayTime(opensAt)}, 30 minutes avant.
              </p>
            )}
          </section>
          <ProductList products={board.products} />
        </div>
      )}
      {session.startedAt && (
        <>
          <div className="kpis">
            <Kpi
              dark
              label="Tu as gagné"
              value={formatFcfa(session.earned)}
              hint={session.payoutReason ?? PAYOUT_LABELS[session.payout]}
            />
            <Kpi
              label="Spectateurs au plus fort"
              value={count(session.peakViewers)}
            />
            <Kpi
              label="Acheteurs"
              value={count(stats.interested)}
              hint={`${count(stats.buyers)} avec un panier`}
            />
            <Kpi label="Ventes prévues" value={formatFcfa(stats.forecast)} />
          </div>
          <div className="split even">
            <section className="panel">
              <h2>Acheteurs</h2>
              {board.leads.length === 0 && (
                <p className="muted">Personne n’a commandé cette fois.</p>
              )}
              <ul className="list">
                {board.leads.map((l) => (
                  <Row
                    key={l.id}
                    icon="user"
                    title={l.nickname}
                    detail={
                      l.items.length
                        ? l.items
                            .map((i) => `${i.quantity} × ${itemName(i)}`)
                            .join(", ")
                        : "Sans panier"
                    }
                  >
                    {l.total != null && <strong>{formatFcfa(l.total)}</strong>}
                  </Row>
                ))}
              </ul>
              {stats.comments > 0 && (
                <p className="hint">
                  {plural(stats.comments, "commentaire")} pendant le live.
                </p>
              )}
            </section>
            <ProductList products={board.products} />
          </div>
        </>
      )}
    </div>
  );
}
