"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { NETWORK_LABELS, walletApi, WalletSummary, WalletTransaction } from "@/lib/api";
import { byGain, gain, TASK_LABELS, usualViews } from "@/lib/creator";
import { count, day, formatFcfa, plural } from "@/lib/format";
import { useWork, Work } from "../_creator/use-creator";
import { Icon } from "../_shell/icons";
import { PageHead } from "../_ui/page-head";
import { Kpi } from "../_ui/parts";
import { CountUp } from "../count-up";
import { LoadingCard } from "../loading-card";
import { FirstName } from "./first-name";
import { FirstSteps } from "./first-steps";
import { TodoPanel, useTodo } from "./todo-panel";

/** What this month's validated posts brought in. */
function earnedThisMonth(lines: WalletTransaction[]) {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  return lines
    .filter(
      (t) =>
        t.type === "EARNING" &&
        t.status !== "CANCELLED" &&
        new Date(t.createdAt) >= start,
    )
    .reduce((sum, t) => sum + t.amount, 0);
}

export function CreatorHome() {
  const { user, work, error } = useWork();
  const [money, setMoney] = useState<{
    wallet: WalletSummary;
    lines: WalletTransaction[];
  } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    Promise.all([walletApi.summary(), walletApi.transactions()]).then(
      ([wallet, lines]) => setMoney({ wallet, lines }),
      (e) => setFailed((e as Error).message),
    );
  }, [user]);

  if (!user || !work || !money) {
    const message = error ?? failed;
    return message ? <p className="error">{message}</p> : <LoadingCard />;
  }
  return work.posts.length ? (
    <Home name={user.firstName} work={work} {...money} />
  ) : (
    <FirstSteps user={user} work={work} />
  );
}

function Home({
  name,
  work,
  wallet,
  lines,
}: {
  name: string | null;
  work: Work;
  wallet: WalletSummary;
  lines: WalletTransaction[];
}) {
  const { items } = useTodo();
  const valid = work.posts.filter((p) => p.reviewStatus === "VALIDATED");
  const refused = work.posts.filter((p) => p.reviewStatus === "REJECTED");
  const judged = valid.length + refused.length;
  const views = valid.reduce((sum, p) => sum + p.validViews, 0);
  const enough = wallet.available >= wallet.minWithdrawal;
  const next = wallet.nextRelease;
  const best = work.tasks
    .filter((t) => !t.locked)
    .sort(byGain(work.posts, work.accounts))[0];
  const usual = best && usualViews(best.network, work.posts, work.accounts);

  return (
    <div className="page">
      <PageHead
        title={name ? `Bonjour ${name}` : "Bonjour"}
        hint={
          items.length
            ? `${plural(items.length, "chose")} à faire`
            : "Rien à faire pour l’instant"
        }
      >
        <Link className="button small wide-only" href="/taches">
          <Icon name="megaphone" size={18} />
          Voir les tâches
        </Link>
      </PageHead>
      <FirstName />

      <div className="kpis home">
        <section className="panel kpi dark balance">
          <span>Disponible</span>
          {next && (
            <small className="soon">
              +{formatFcfa(next.amount)} le {day(next.at)}
            </small>
          )}
          <strong>
            <CountUp value={wallet.available} format={formatFcfa} />
          </strong>
          <small className="state">
            {!wallet.withdrawalsOpen
              ? "Vérifie ton identité pour retirer"
              : enough
                ? "Retrait possible"
                : `Retrait dès ${formatFcfa(wallet.minWithdrawal)}`}
          </small>
          <Link className="button" href="/portefeuille">
            {enough && wallet.withdrawalsOpen ? "Retirer" : "Voir mes gains"}
          </Link>
        </section>
        <Kpi
          label="Gagné ce mois"
          value={formatFcfa(earnedThisMonth(lines))}
          hint={next ? `Disponible le ${day(next.at)}` : "Sur tes publications validées"}
        />
        <Kpi
          label="Vues validées"
          value={count(views)}
          hint={`sur ${plural(valid.length, "publication")}`}
        />
        <Kpi
          label="Taux de validation"
          value={judged ? `${Math.round((valid.length / judged) * 100)} %` : "–"}
          hint={
            judged
              ? `${plural(valid.length, "validée")}, ${plural(refused.length, "refusée")}`
              : "Dès ta première validation"
          }
        />
      </div>

      <div className="split">
        <TodoPanel>
          <p>Choisis une tâche pour gagner plus.</p>
          <Link className="button secondary" href="/taches">
            Voir les tâches
          </Link>
        </TodoPanel>
        <div className="col">
          {best ? (
            <section className="panel">
              <div className="panel-head">
                <h2>Tâche pour toi</h2>
                <span className="pill">{NETWORK_LABELS[best.network]}</span>
              </div>
              <div>
                <h3>{best.campaign.title}</h3>
                <p className="hint">
                  {TASK_LABELS[best.contentType]} · jusqu’au{" "}
                  {day(best.campaign.endsAt)}
                </p>
              </div>
              <div className="offer">
                {usual ? (
                  <p>
                    <span>
                      Avec {plural(usual.views, "vue")}, {usual.from}
                    </span>
                    <strong className="money">
                      ≈ {formatFcfa(gain(usual.views, best.creatorRatePer1000))}
                    </strong>
                  </p>
                ) : (
                  <p>
                    <span>Pour 1 000 vues vérifiées</span>
                    <strong className="money">
                      {formatFcfa(best.creatorRatePer1000)}
                    </strong>
                  </p>
                )}
                <Link
                  className="button coral"
                  href={`/taches?tache=${best.id}`}
                >
                  Voir la tâche
                </Link>
              </div>
            </section>
          ) : (
            <section className="panel">
              <h2>Aucune tâche ouverte</h2>
              <p className="hint">
                {work.closed.length || work.tasks.length
                  ? "Il y en a à débloquer : ajoute un compte ou une compétence."
                  : "Tu reçois une notification dès qu’il y en a une."}
              </p>
              <Link className="button secondary" href="/taches">
                Voir les tâches
              </Link>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
