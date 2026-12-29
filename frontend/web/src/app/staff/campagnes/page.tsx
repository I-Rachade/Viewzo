"use client";

import { useState } from "react";
import {
  contactOf,
  formatFcfa,
  nameOf,
  NETWORK_LABELS,
  PACKAGE_LABELS,
  staffApi,
  StaffCampaign,
} from "@/lib/api";
import { count, day, plural } from "@/lib/format";
import { TASK_LABELS } from "@/lib/creator";
import { PageHead } from "../../_ui/page-head";
import { BriefLines, Downloads, NETWORK_ICONS } from "../../_ui/task";
import { Icon } from "../../_shell/icons";
import { countryName } from "../../country-select";
import { LoadingCard } from "../../loading-card";
import { useAsk } from "../_sections/ask";
import { Desk, Facts, StaffSearch, Tick } from "../_sections/parts";
import { useQueue } from "../_sections/use-queue";
import { useMember } from "../_sections/use-staff";

export default function CampaignsPage() {
  const me = useMember();
  if (!me) return <LoadingCard />;
  return <Campaigns canDecide={me.moderates} refresh={me.refresh} />;
}

function Campaigns({
  canDecide,
  refresh,
}: {
  canDecide: boolean;
  refresh: () => void;
}) {
  const queue = useQueue(staffApi.campaigns, refresh);
  return (
    <div className="page">
      <PageHead
        title="Campagnes à valider"
        hint={queue.items ? `${count(queue.items.length)} en attente` : undefined}
      >
        <StaffSearch />
      </PageHead>
      {queue.error && (
        <p className="note refused" role="alert">
          {queue.error}
        </p>
      )}
      <Desk
        label="Campagnes à valider"
        items={queue.items}
        line={(c) => ({
          id: c.id,
          title: c.title,
          detail: `${formatFcfa(c.budget)}${c.fundedAt ? " payés" : ""}`,
          badge: (
            <span className={`pill ${c.fundedAt ? "paid" : "pending"}`}>
              {c.fundedAt ? "Payée" : "Non payée"}
            </span>
          ),
        })}
        empty={{
          icon: "megaphone",
          title: "Aucune campagne à valider",
          text: "Une campagne arrive ici dès que son annonceur l’a payée.",
        }}
      >
        {(c) => (
          <CampaignFile
            campaign={c}
            busy={queue.busy}
            canDecide={canDecide}
            onReview={(input) =>
              queue.act(() => staffApi.reviewCampaign(c.id, input))
            }
          />
        )}
      </Desk>
    </div>
  );
}

/** What the team looks at before creators see a campaign. */
const toCheck = (c: StaffCampaign) => [
  "La marque appartient à l’annonceur",
  "Aucune promesse trompeuse",
  "Images et musique : droits en règle",
  `Produit autorisé : ${c.countries.map(countryName).join(", ")}`,
  "Visuel lisible sur téléphone",
];

function CampaignFile({
  campaign: c,
  busy,
  canDecide,
  onReview,
}: {
  campaign: StaffCampaign;
  busy: boolean;
  canDecide: boolean;
  onReview: (input: Parameters<typeof staffApi.reviewCampaign>[1]) => void;
}) {
  const checks = toCheck(c);
  const [seen, setSeen] = useState<boolean[]>(checks.map(() => false));
  const { ask, dialog } = useAsk();
  const left = seen.filter((x) => !x).length;
  const money = c.fundedAt
    ? `Les ${formatFcfa(c.budget)} reviennent sur le solde de l’annonceur.`
    : "Rien n’a encore été payé.";
  const missing = checks.filter((_, i) => !seen[i]);

  async function correct() {
    const reason = await ask({
      title: "Demander une correction ?",
      text: `${money} L’annonceur corrige une copie de sa campagne et la renvoie.`,
      action: "Envoyer la demande",
      reason: {
        label: "Ce qu’il faut corriger, lu par l’annonceur",
        placeholder: "Ex. : le prix écrit sur l’image est illisible",
      },
    });
    if (reason) onReview({ status: "REJECTED", correction: true, reason });
  }

  async function refuse() {
    const reason = await ask({
      title: "Refuser cette campagne ?",
      text: money,
      action: c.fundedAt ? "Refuser et rembourser" : "Refuser",
      danger: true,
      reason: { label: "Motif, lu par l’annonceur" },
    });
    if (reason) onReview({ status: "REJECTED", reason });
  }

  return (
    <section className="panel file">
      {dialog}
      <div className="campaign-file">
        <div>
          <span className="group-title">Ce que verra le créateur</span>
          <CreatorCard campaign={c} />
        </div>
        <div className="col">
          <h2>À contrôler</h2>
          <div className="ticks">
            {checks.map((text, i) => (
              <Tick
                key={text}
                checked={seen[i]}
                onChange={(v) => setSeen(seen.map((x, j) => (j === i ? v : x)))}
              >
                {text}
              </Tick>
            ))}
          </div>
          <Facts
            lines={[
              ["Dates", `${day(c.startsAt)} au ${day(c.endsAt)}`],
              ["Pays", c.countries.map(countryName).join(", ")],
              ["Villes", c.cities.join(", ")],
              [
                "Annonceur",
                `${nameOf(c.advertiser)} · ${
                  c.advertiser.accepted
                    ? plural(c.advertiser.accepted, "campagne acceptée", "campagnes acceptées")
                    : "1re campagne"
                }`,
              ],
              ["Contact", contactOf(c.advertiser)],
              ["Niveau", String(c.advertiser.level)],
              ["Formule", PACKAGE_LABELS[c.package]],
              ["Budget", formatFcfa(c.budget)],
              ["Code", `#${c.code}`],
              [
                "Correction de",
                c.corrects && `une campagne refusée : ${c.corrects.reason ?? "sans motif"}`,
              ],
            ]}
          />
        </div>
      </div>
      {canDecide ? (
        <>
          <hr />
          <div className="file-actions">
            <button
              type="button"
              className="small"
              disabled={busy || left > 0}
              onClick={() => onReview({ status: "ACTIVE" })}
            >
              Valider et suivant
            </button>
            <button
              type="button"
              className="small secondary"
              disabled={busy}
              onClick={correct}
            >
              Demander une correction
            </button>
            <button
              type="button"
              className="link danger-link"
              disabled={busy}
              onClick={refuse}
            >
              {c.fundedAt ? "Refuser et rembourser" : "Refuser"}
            </button>
          </div>
          {left > 0 && (
            <p className="muted">
              Pour valider, coche encore :{" "}
              {missing.map((m) => m.charAt(0).toLowerCase() + m.slice(1)).join(", ")}.
            </p>
          )}
        </>
      ) : (
        <p className="muted">Lecture seule pour ton rôle.</p>
      )}
    </section>
  );
}

function CreatorCard({ campaign: c }: { campaign: StaffCampaign }) {
  const picture = c.files.find((f) => f.purpose === "ASSET" && f.kind === "IMAGE");
  const video = c.files.find((f) => f.purpose === "ASSET" && f.kind === "VIDEO");
  const spoken = c.files.filter((f) => f.purpose === "BRIEF" && f.kind !== "PDF");
  return (
    <div className="creator-card">
      {picture ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={picture.url} alt="Visuel de la campagne" />
      ) : video ? (
        <video controls preload="metadata" src={video.url} />
      ) : (
        <span className="no-picture">
          <Icon name={NETWORK_ICONS[c.platforms[0]?.network] ?? "photo"} size={34} />
          Aucun visuel fourni
        </span>
      )}
      <strong>{c.title}</strong>
      <ul>
        {c.platforms.map((p) => (
          <li key={`${p.network}-${p.contentType}`}>
            {NETWORK_LABELS[p.network]} · {TASK_LABELS[p.contentType].toLowerCase()}
            <span>
              {formatFcfa(p.budget)}
              {p.estimatedViews > 0 && ` · ${count(p.estimatedViews)} vues`}
            </span>
          </li>
        ))}
      </ul>
      <BriefLines brief={c} />
      {spoken.map((f) =>
        f.kind === "AUDIO" ? (
          <audio key={f.id} controls preload="none" src={f.url} />
        ) : (
          <video key={f.id} controls preload="none" src={f.url} />
        ),
      )}
      <Downloads brief={c} />
    </div>
  );
}
