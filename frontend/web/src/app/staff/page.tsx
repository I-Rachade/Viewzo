"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { formatFcfa, JournalEntry, staffApi, StaffHome } from "@/lib/api";
import { capital, count, nearDay, plural } from "@/lib/format";
import { IconName } from "../_shell/icons";
import { PageHead } from "../_ui/page-head";
import { Badge, Row, Tone } from "../_ui/parts";
import { countryName } from "../country-select";
import { LoadingCard } from "../loading-card";
import {
  delayOf,
  GROUP_ICONS,
  hoursSince,
  StaffSearch,
  TONES,
  waited,
} from "./_sections/parts";
import { useMember } from "./_sections/use-staff";

// Where the tabs of the first back-office went: old links keep working.
const OLD_TABS: Record<string, string> = {
  accounts: "comptes",
  identity: "identites",
  campaigns: "campagnes",
  disputes: "litiges",
  withdrawals: "retraits",
  lives: "lives",
  market: "marche",
  team: "equipe",
  countries: "reglages",
  modules: "reglages",
};

export default function StaffPage() {
  return (
    <Suspense fallback={<LoadingCard />}>
      <Staff />
    </Suspense>
  );
}

function Staff() {
  const router = useRouter();
  const old = OLD_TABS[useSearchParams().get("tab") ?? ""];
  useEffect(() => {
    if (old) router.replace(`/staff/${old}`);
  }, [old, router]);
  return old ? <LoadingCard /> : <Overview />;
}

interface Card {
  href: string;
  icon: IconName;
  n: number;
  one: string;
  many: string;
  detail: string;
  badge?: { label: string; tone: Tone };
  // The most urgent comes first.
  order: number;
}

/** What waits for the team, the most urgent first. */
function cardsOf(
  home: StaffHome,
  counts: NonNullable<ReturnType<typeof useMember>>["counts"],
  pays: boolean,
): Card[] {
  const since = (at: string | null) => (at ? `depuis ${waited(at)}` : "");
  const promise = (at: string | null, hours = 48) =>
    at ? `le plus ancien : ${waited(at)} sur ${hours} h promises` : "";
  const join = (...parts: (string | false | null)[]) =>
    parts.filter(Boolean).join(" · ");
  const queue = (at: string | null, hours = 48) => ({
    badge: at ? delayOf(at, hours) : undefined,
    order: hoursSince(at) / hours,
  });
  const cards: Card[] = [
    {
      href: "/staff/litiges",
      icon: "alert",
      n: counts.disputes,
      one: "Litige ouvert",
      many: "Litiges ouverts",
      detail: join(
        home.disputes.frozen > 0 && `${formatFcfa(home.disputes.frozen)} gelés`,
        since(home.disputes.oldest),
      ),
      badge: counts.overdueDisputes
        ? { label: "En retard", tone: "refused" }
        : { label: "À voir en premier", tone: "refused" },
      // A dispute stops someone's money: before everything else.
      order: 10,
    },
    {
      href: "/staff/publications",
      icon: "list",
      n: counts.assignments,
      one: "Publication à vérifier",
      many: "Publications à vérifier",
      detail: join(
        counts.alerts > 0 && plural(counts.alerts, "alerte fraude", "alertes fraude"),
        home.posts.views > 0 && `${count(home.posts.views)} vues déclarées`,
      ),
      ...queue(home.posts.oldest),
      ...(counts.alerts
        ? {
            badge: { label: plural(counts.alerts, "alerte"), tone: "refused" as const },
            order: 5,
          }
        : {}),
    },
    ...(pays
      ? [
          {
            href: "/staff/retraits",
            icon: "card" as const,
            n: counts.withdrawals,
            one: "Retrait à envoyer",
            many: "Retraits à envoyer",
            detail: join(
              home.withdrawals.amount !== null &&
                formatFcfa(home.withdrawals.amount),
              since(home.withdrawals.oldest),
            ),
            ...queue(home.withdrawals.oldest),
          },
        ]
      : []),
    {
      href: "/staff/comptes",
      icon: "at",
      n: counts.accounts,
      one: "Compte réseau",
      many: "Comptes réseaux",
      detail: promise(home.accounts.oldest),
      ...queue(home.accounts.oldest),
    },
    {
      href: "/staff/identites",
      icon: "shield",
      n: counts.identity,
      one: "Identité à revoir",
      many: "Identités à revoir",
      detail:
        counts.identity === 1 && home.identity.faceMatch !== null
          ? `ressemblance ${Math.round(home.identity.faceMatch)} sur 100`
          : promise(home.identity.oldest),
      ...queue(home.identity.oldest),
    },
    {
      href: "/staff/campagnes",
      icon: "megaphone",
      n: counts.campaigns,
      one: "Campagne à valider",
      many: "Campagnes à valider",
      detail: join(
        home.campaigns.paid > 0 && `${formatFcfa(home.campaigns.paid)} payés`,
        since(home.campaigns.oldest),
      ),
      ...queue(home.campaigns.oldest),
    },
  ];
  return cards.sort((a, b) => (b.n ? b.order : -1) - (a.n ? a.order : -1));
}

function Overview() {
  const me = useMember();
  const known = !!me;
  const [home, setHome] = useState<StaffHome | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (known) staffApi.home().then(setHome, (e) => setError((e as Error).message));
  }, [known]);

  if (!me || (!home && !error)) return <LoadingCard />;
  if (!home) return <p className="error">{error}</p>;
  const { money, checks } = home;
  const wrong = checks?.filter((c) => c.problems) ?? [];
  const cards = cardsOf(home, me.counts, me.pays);
  const today = new Intl.DateTimeFormat("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date());

  return (
    <div className="page">
      <PageHead
        title="Vue d’ensemble"
        hint={`${capital(today)} · ${
          me.countries.length
            ? me.countries.map(countryName).join(", ")
            : "tous les pays"
        }`}
      >
        <StaffSearch />
      </PageHead>

      <div className="queue-cards">
        {cards.map((c) => (
          <Link
            key={c.href}
            href={c.href}
            className={`panel queue-card${c.n ? "" : " done"}`}
          >
            <span className="queue-top">
              <Badge icon={c.icon} tone={c.n ? "accent" : "neutral"} />
              {c.n ? (
                c.badge && (
                  <span className={`pill ${c.badge.tone}`}>{c.badge.label}</span>
                )
              ) : (
                <span className="pill neutral">Rien à faire</span>
              )}
            </span>
            <strong>{count(c.n)}</strong>
            <b>{c.n > 1 ? c.many : c.one}</b>
            {!!c.n && c.detail && <small>{c.detail}</small>}
          </Link>
        ))}
      </div>

      {(!!home.lives || !!home.reports) && (
        <section className="panel">
          <ul className="list">
            {!!home.lives && (
              <Row
                icon="live"
                tone="pending"
                title={plural(home.lives, "live à traiter", "lives à traiter")}
                detail="Offre à valider ou audience à contrôler"
              >
                <Link className="button small secondary" href="/staff/lives">
                  Voir
                </Link>
              </Row>
            )}
            {!!home.reports && (
              <Row
                icon="shop"
                tone="pending"
                title={plural(home.reports, "signalement")}
                detail="Un acheteur se plaint d’un produit ou d’une boutique"
              >
                <Link className="button small secondary" href="/staff/marche">
                  Voir
                </Link>
              </Row>
            )}
          </ul>
        </section>
      )}

      <div className={money ? "split" : undefined}>
        {money && (
          <section className="panel">
            <div className="panel-head">
              <h2>Argent sur la plateforme</h2>
              <Link href="/staff/finances">Finances</Link>
            </div>
            <dl className="facts">
              <div>
                <dt>Séquestre des campagnes et des lives</dt>
                <dd>{formatFcfa(money.escrow.campaigns + money.escrow.lives)}</dd>
              </div>
              <div>
                <dt>Sur les comptes, disponible ou en attente</dt>
                <dd>{formatFcfa(money.wallets.available + money.wallets.held)}</dd>
              </div>
              <div>
                <dt>Retraits demandés</dt>
                <dd>{formatFcfa(money.requested.amount)}</dd>
              </div>
              <div>
                <dt>Contrôle des comptes</dt>
                <dd>
                  {wrong.length ? (
                    <Link className="pill refused" href="/staff/finances">
                      {plural(wrong.length, "écart")}
                    </Link>
                  ) : (
                    <span className="pill paid">Juste</span>
                  )}
                </dd>
              </div>
            </dl>
          </section>
        )}
        <section className="panel">
          <div className="panel-head">
            <h2>{me.admin ? "Dernières décisions" : "Mes dernières décisions"}</h2>
            {me.admin && <Link href="/staff/journal">Journal</Link>}
          </div>
          {home.decisions.length ? (
            <ul className="list">
              {home.decisions.map((d) => (
                <Decision key={d.id} entry={d} />
              ))}
            </ul>
          ) : (
            <p className="muted">Aucune décision pour le moment.</p>
          )}
        </section>
      </div>
    </div>
  );
}

function Decision({ entry: d }: { entry: JournalEntry }) {
  return (
    <Row
      icon={GROUP_ICONS[d.group]}
      tone={TONES[d.tone]}
      title={d.link ? <Link href={d.link}>{d.title}</Link> : d.title}
      detail={d.subject}
    >
      <small className="muted">{nearDay(d.at)}</small>
    </Row>
  );
}
