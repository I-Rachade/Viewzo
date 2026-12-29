"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  nameOf,
  NETWORK_LABELS,
  PostQueue,
  PostReviewStatus,
  REVIEW_STATUS_LABELS,
  REVIEW_STATUS_TONES,
  SocialNetwork,
  StaffPostRow,
  staffPostsApi,
} from "@/lib/api";
import { count, plural } from "@/lib/format";
import { Icon } from "../../_shell/icons";
import { Filters } from "../../_ui/filters";
import { PageHead } from "../../_ui/page-head";
import { Empty } from "../../_ui/parts";
import { CountrySelect } from "../../country-select";
import { LoadingCard } from "../../loading-card";
import { Initials, RiskPill, waited } from "../_sections/parts";
import { useMember } from "../_sections/use-staff";

const FILTERS: { key: PostQueue; label: string }[] = [
  { key: "TO_REVIEW", label: "À vérifier" },
  { key: "NEEDS_FIX", label: "À corriger" },
  { key: "VALIDATED", label: "Validées" },
  { key: "REJECTED", label: "Refusées" },
  { key: "ONLINE_CHECK", label: "Contrôle 30 jours" },
  { key: "ALL", label: "Toutes" },
];

const EMPTY: Record<PostQueue, string> = {
  TO_REVIEW: "Aucune publication à vérifier",
  NEEDS_FIX: "Aucune correction attendue",
  VALIDATED: "Aucune publication validée",
  REJECTED: "Aucune publication refusée",
  ONLINE_CHECK: "Aucun contrôle à faire",
  ALL: "Aucune publication",
};

interface Answer {
  asked: string;
  counts: Record<PostReviewStatus | "ONLINE_CHECK", number>;
  items: StaffPostRow[];
}

export default function PublicationsPage() {
  const me = useMember();
  if (!me) return <LoadingCard />;
  return <Publications />;
}

/** Every published post, the riskiest first. */
function Publications() {
  const [status, setStatus] = useState<PostQueue>("TO_REVIEW");
  const [network, setNetwork] = useState<SocialNetwork | "">("");
  const [country, setCountry] = useState("");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<"risk" | "date">("risk");
  const [data, setData] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);

  const asked = JSON.stringify([status, network, country, q.trim(), sort]);
  useEffect(() => {
    let stale = false;
    const [status, network, country, q, sort] = JSON.parse(asked);
    const timer = setTimeout(
      () =>
        staffPostsApi
          .list({
            status,
            network: network || undefined,
            country: country || undefined,
            q: q || undefined,
            sort,
          })
          .then(
            (r) => {
              if (stale) return;
              setData({ asked, ...r });
              setError(null);
            },
            (e) => {
              if (!stale) setError((e as Error).message);
            },
          ),
      q ? 300 : 0,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [asked]);

  const items = data?.asked === asked ? data.items : null;
  const waiting = data?.counts.TO_REVIEW;

  return (
    <div className="page">
      <PageHead
        title="Publications"
        hint={
          waiting === undefined
            ? undefined
            : waiting
              ? `${count(waiting)} à vérifier${sort === "risk" ? ", la plus risquée d’abord" : ""}`
              : "Tout est vérifié"
        }
      >
        <label className="search-box slim">
          <Icon name="search" size={18} />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Un nom, un numéro, un code VZ…"
            aria-label="Chercher dans les publications"
          />
        </label>
      </PageHead>
      <Filters
        label="État des publications"
        value={status}
        onChange={setStatus}
        options={FILTERS.map((f) => ({
          ...f,
          count: f.key === "ALL" ? undefined : data?.counts[f.key],
        }))}
      />
      <div className="bar-row selects">
        <label>
          Réseau
          <select
            value={network}
            onChange={(e) => setNetwork(e.target.value as SocialNetwork | "")}
          >
            <option value="">Tous</option>
            {(Object.keys(NETWORK_LABELS) as SocialNetwork[]).map((n) => (
              <option key={n} value={n}>
                {NETWORK_LABELS[n]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Pays
          <CountrySelect value={country} emptyLabel="Tous" onChange={setCountry} />
        </label>
        <label>
          Ordre
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as "risk" | "date")}
          >
            <option value="risk">Risque d’abord</option>
            <option value="date">Plus récentes</option>
          </select>
        </label>
      </div>
      {status === "ONLINE_CHECK" && (
        <p className="note">
          Ces publications ont été validées il y a 30 jours. Ouvre le lien : la
          vidéo doit toujours être en ligne.
        </p>
      )}
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      {!items && !error && <div className="skeleton" />}
      {items?.length === 0 && (
        <section className="panel">
          <Empty icon="list" title={EMPTY[status]} />
        </section>
      )}
      {!!items?.length && (
        <section className="panel table-panel">
          <table className="lines posts">
            <thead>
              <tr>
                <th>Créateur</th>
                <th>Campagne</th>
                <th>Réseau</th>
                <th>Envoyée</th>
                <th>Vues déclarées</th>
                <th>Preuves</th>
                <th>Risque</th>
                <th>
                  <span className="sr-only">Dossier</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <Line key={p.id} post={p} status={status} />
              ))}
            </tbody>
          </table>
        </section>
      )}
      {items?.length === 200 && (
        <p className="muted">
          Les 200 premières sont affichées. Cherche un nom ou un code pour en
          voir d’autres.
        </p>
      )}
    </div>
  );
}

function Line({ post: p, status }: { post: StaffPostRow; status: PostQueue }) {
  const name = nameOf(p.creator);
  return (
    <tr>
      <td>
        <span className="who">
          <Initials name={name} />
          <span>
            <strong>
              {name}
              {p.handle &&
                p.network !== "WHATSAPP_STATUS" &&
                ` · @${p.handle.replace(/^@/, "")}`}
            </strong>
            <small className="muted under">
              {p.creator.firstName
                ? (p.creator.phone ?? p.creator.email)
                : p.creator.country}
            </small>
          </span>
        </span>
      </td>
      <td data-label="Campagne">{p.campaign.title}</td>
      <td data-label="Réseau">{NETWORK_LABELS[p.network]}</td>
      <td data-label="Envoyée">
        {p.submittedAt ? `il y a ${waited(p.submittedAt)}` : "–"}
      </td>
      <td data-label="Vues déclarées">
        <strong>{p.latestViews === null ? "–" : count(p.latestViews)}</strong>
        {p.validViews > 0 && (
          <small className="muted under">
            {plural(p.validViews, "validée")}
          </small>
        )}
      </td>
      <td data-label="Preuves">{p.proofs}</td>
      <td data-label={status === "ALL" ? "État" : "Risque"}>
        {status === "ALL" ? (
          <span className={`pill ${REVIEW_STATUS_TONES[p.reviewStatus]}`}>
            {REVIEW_STATUS_LABELS[p.reviewStatus]}
          </span>
        ) : (
          <RiskPill score={p.riskScore} />
        )}
      </td>
      <td className="end">
        <Link
          className={`button small${p.riskScore >= 50 && status === "TO_REVIEW" ? "" : " secondary"}`}
          href={`/staff/publications/${p.id}`}
        >
          Ouvrir
        </Link>
      </td>
    </tr>
  );
}
