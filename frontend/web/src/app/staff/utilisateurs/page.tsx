"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import {
  ACCOUNT_STATUS_LABELS,
  FoundRecord,
  formatFcfa,
  IdentityStatus,
  NETWORK_LABELS,
  PeopleKind,
  PROFILE_LABELS,
  staffApi,
  StaffPerson,
  STATUS_LABELS,
} from "@/lib/api";
import { count, plural } from "@/lib/format";
import { Icon } from "../../_shell/icons";
import { Filters } from "../../_ui/filters";
import { PageHead } from "../../_ui/page-head";
import { Empty, Row } from "../../_ui/parts";
import { countryName } from "../../country-select";
import { LoadingCard } from "../../loading-card";
import { Initials } from "../_sections/parts";
import { useMember } from "../_sections/use-staff";

const KINDS: { key: PeopleKind; label: string }[] = [
  { key: "ALL", label: "Tous" },
  { key: "CREATOR", label: "Créateurs" },
  { key: "ADVERTISER", label: "Annonceurs" },
  { key: "SUSPENDED", label: "Suspendus" },
];

const IDENTITY: Record<IdentityStatus, [string, string]> = {
  APPROVED: ["Vérifiée", "paid"],
  IN_REVIEW: ["À revoir", "pending"],
  DECLINED: ["Refusée", "refused"],
  STARTED: ["Non faite", "neutral"],
  ABANDONED: ["Non faite", "neutral"],
};

/** What is going on with this person, in a few words. */
const toKnow = (p: StaffPerson) =>
  [
    p.shopSuspended && "boutique suspendue",
    p.accountsSuspended > 0 &&
      plural(p.accountsSuspended, "compte suspendu", "comptes suspendus"),
    p.disputes > 0 && plural(p.disputes, "litige"),
    p.withdrawals > 0 && plural(p.withdrawals, "retrait"),
    p.accountsToReview > 0 && plural(p.accountsToReview, "compte à vérifier", "comptes à vérifier"),
    p.postsToReview > 0 &&
      plural(p.postsToReview, "publication à vérifier", "publications à vérifier"),
    p.postsToFix > 0 && plural(p.postsToFix, "capture à refaire", "captures à refaire"),
    p.campaignsToReview > 0 &&
      plural(p.campaignsToReview, "campagne à valider", "campagnes à valider"),
    p.campaignsToPay > 0 && plural(p.campaignsToPay, "campagne à payer", "campagnes à payer"),
    p.campaignsActive > 0 &&
      plural(p.campaignsActive, "campagne active", "campagnes actives"),
  ]
    .filter(Boolean)
    .slice(0, 3)
    .join(", ");

export default function PeoplePage() {
  return (
    <Suspense fallback={<LoadingCard />}>
      <Entry />
    </Suspense>
  );
}

function Entry() {
  const me = useMember();
  if (!me) return <LoadingCard />;
  return <People />;
}

interface Answer {
  asked: string;
  total: number;
  more: boolean;
  found: FoundRecord[];
  items: StaffPerson[];
}

function People() {
  const router = useRouter();
  const path = usePathname();
  const fromLink = useSearchParams().get("q") ?? "";
  const [q, setQ] = useState(fromLink);
  const [linked, setLinked] = useState(fromLink);
  // A search made from another page while this one was kept.
  if (fromLink !== linked) {
    setLinked(fromLink);
    setQ(fromLink);
  }
  const [kind, setKind] = useState<PeopleKind>("ALL");
  const [data, setData] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const text = q.trim();
  const asked = `${kind}|${text}`;
  useEffect(() => {
    let stale = false;
    const [kind, ...rest] = asked.split("|");
    const wanted = rest.join("|");
    const timer = setTimeout(
      () =>
        staffApi.people(wanted, kind as PeopleKind).then(
          (r) => {
            if (stale) return;
            setData({ asked, ...r });
            setError(null);
          },
          (e) => {
            if (!stale) setError((e as Error).message);
          },
        ),
      wanted ? 300 : 0,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [asked]);

  const shown = data?.asked === asked ? data : null;

  async function more() {
    if (!shown) return;
    setBusy(true);
    try {
      const next = await staffApi.people(text, kind, Math.ceil(shown.items.length / 50));
      setData({
        ...shown,
        more: next.more,
        items: [
          ...shown.items,
          ...next.items.filter((p) => !shown.items.some((o) => o.id === p.id)),
        ],
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <PageHead
        title="Utilisateurs"
        hint={shown ? plural(shown.total, "personne") : undefined}
      />
      <form
        className="search-box"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          router.replace(text ? `${path}?q=${encodeURIComponent(text)}` : path);
        }}
      >
        <Icon name="search" />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Un nom, un numéro, un e-mail, un code VZ"
          aria-label="Chercher une personne, un compte ou une campagne"
        />
      </form>
      <Filters label="Personnes affichées" value={kind} onChange={setKind} options={KINDS} />
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      {!shown && !error && <div className="skeleton" />}
      {!!shown?.found.length && (
        <section className="panel">
          <h2>Ce code correspond à</h2>
          <ul className="list">
            {shown.found.map((f) => (
              <Row
                key={f.code}
                icon={f.kind === "CAMPAIGN" ? "megaphone" : "at"}
                title={f.title}
                detail={
                  f.kind === "CAMPAIGN"
                    ? `Campagne #${f.code} · ${STATUS_LABELS[f.status].toLowerCase()}`
                    : `Compte ${NETWORK_LABELS[f.network]} · ${f.code} · ${ACCOUNT_STATUS_LABELS[f.status].toLowerCase()}`
                }
              >
                {f.kind === "CAMPAIGN" && (
                  <Link
                    className="button small secondary"
                    href={`/staff/createurs/${f.userId}`}
                  >
                    Annonceur
                  </Link>
                )}
              </Row>
            ))}
          </ul>
        </section>
      )}
      {shown && !shown.items.length && (
        <section className="panel">
          <Empty icon="users" title="Personne ici">
            {text && <p>Essaie avec un numéro, un e-mail ou un code VZ.</p>}
          </Empty>
        </section>
      )}
      {!!shown?.items.length && (
        <section className="panel table-panel">
          <table className="lines people">
            <thead>
              <tr>
                <th>Personne</th>
                <th>Profil</th>
                <th>Identité</th>
                <th>Argent</th>
                <th>À savoir</th>
                <th>
                  <span className="sr-only">Dossier</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.items.map((p) => {
                const [idText, idTone] = p.identity
                  ? IDENTITY[p.identity]
                  : ["Non faite", "neutral"];
                return (
                  <tr key={p.id}>
                    <td>
                      <span className="who">
                        <Initials name={p.name} />
                        <span>
                          <strong>{p.name}</strong>
                          <small className="muted under">
                            {[p.phone ?? p.email, countryName(p.country)]
                              .filter(Boolean)
                              .join(" · ")}
                          </small>
                        </span>
                      </span>
                    </td>
                    <td data-label="Profil">
                      {p.profiles
                        .map((x) => `${PROFILE_LABELS[x.type]} ${x.level}`)
                        .join(", ") || "–"}
                    </td>
                    <td data-label="Identité">
                      <span className={`pill ${idTone}`}>{idText}</span>
                    </td>
                    <td data-label="Argent">
                      <strong>{formatFcfa(p.balance)}</strong>
                    </td>
                    <td data-label="À savoir">{toKnow(p) || "–"}</td>
                    <td className="end">
                      <Link
                        className="button small secondary"
                        href={`/staff/createurs/${p.id}`}
                      >
                        Ouvrir
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}
      {shown?.more && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={more}
        >
          Voir plus ({count(shown.total - shown.items.length)} restantes)
        </button>
      )}
    </div>
  );
}
