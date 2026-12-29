"use client";

import Link from "next/link";
import { useState } from "react";
import {
  CampaignObjective,
  CONTENT_TYPE_LABELS,
  ContentCase,
  ContentType,
  formatFcfa,
  NETWORK_LABELS,
  Quote,
  SocialNetwork,
} from "@/lib/api";
import {
  CONTENT_CASES,
  OBJECTIVES,
  UNVERIFIED_MAX,
} from "@/lib/campaigns";
import { count, plural } from "@/lib/format";
import { CountryMultiSelect } from "../../country-select";
import { Files } from "./files";
import { contentOptions, contentTypeOf, daysOf, Form, SetForm } from "./form";
import { Chips, Choice } from "./parts";

interface Props {
  form: Form;
  set: SetForm;
}

export function GoalStep({ form, set }: Props) {
  const days = daysOf(form);
  return (
    <>
      <h2>Que veux-tu obtenir ?</h2>
      <div className="choices two">
        {(Object.keys(OBJECTIVES) as CampaignObjective[]).map((o) => (
          <Choice
            key={o}
            {...OBJECTIVES[o]}
            chosen={form.objective === o}
            onChoose={() => set({ objective: o })}
          />
        ))}
      </div>
      <div className="fields two">
        <label>
          Nom de la campagne
          <input
            value={form.title}
            maxLength={80}
            placeholder="Nouvelle collection Wax"
            onChange={(e) => set({ title: e.target.value })}
          />
        </label>
        <div className="where">
          <label>
            Où ?
            <CountryMultiSelect
              value={form.countries}
              onChange={(countries) => set({ countries })}
            />
          </label>
          <label>
            <span className="sr-only">Villes, facultatif</span>
            <input
              value={form.cities}
              placeholder="Toutes les villes"
              onChange={(e) => set({ cities: e.target.value })}
            />
          </label>
        </div>
        <label>
          Début
          <input
            type="date"
            value={form.startsAt}
            onChange={(e) => set({ startsAt: e.target.value })}
          />
        </label>
        <label>
          Fin
          <input
            type="date"
            value={form.endsAt}
            min={form.startsAt || undefined}
            onChange={(e) => set({ endsAt: e.target.value })}
          />
          {days > 0 && (
            <span className={days < 14 ? "hint warn" : "hint"}>
              {plural(days, "jour")}
              {days < 14 && ", c’est court"}
            </span>
          )}
        </label>
      </div>
    </>
  );
}

const ASSETS =
  "image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm,audio/*,application/pdf";

export function ContentStep({
  form,
  set,
  setFiles,
  onBusy,
}: Props & {
  setFiles: (
    key: "files" | "briefFiles",
    change: (files: Form["files"]) => Form["files"],
  ) => void;
  onBusy: (busy: boolean) => void;
}) {
  return (
    <>
      <h2>Qu’as-tu déjà ?</h2>
      <div className="choices three">
        {(Object.keys(CONTENT_CASES) as ContentCase[]).map((c) => (
          <Choice
            key={c}
            {...CONTENT_CASES[c]}
            chosen={form.contentCase === c}
            onChoose={() => set({ contentCase: c })}
          />
        ))}
      </div>
      {form.contentCase === "NONE" ? (
        <>
          <p className="field-name">Qui crée les vidéos ?</p>
          <div className="choices two">
            <Choice
              title="Les créateurs"
              hint="Chacun filme à sa façon"
              chosen={form.noAssetsChoice === "CREATOR_VIDEOS"}
              onChoose={() => set({ noAssetsChoice: "CREATOR_VIDEOS" })}
            />
            <Choice
              title="Le Studio Viewzo"
              hint="L’équipe prépare un visuel, les créateurs le publient"
              chosen={form.noAssetsChoice === "STUDIO"}
              onChoose={() => set({ noAssetsChoice: "STUDIO" })}
            />
          </div>
        </>
      ) : (
        <>
          <Files
            purpose="ASSET"
            label={
              form.contentCase === "READY"
                ? "Dépose tes images ou vidéos"
                : "Dépose ton logo, tes photos ou tes rushes"
            }
            hint="Images 10 Mo, vidéos 100 Mo. L’envoi reprend après une coupure."
            accept={ASSETS}
            files={form.files}
            onChange={(change) => setFiles("files", change)}
            onBusy={onBusy}
          />
          <details className="fold" open={form.assetUrls !== "" || undefined}>
            <summary>Mettre un lien à la place</summary>
            <label>
              Liens vers tes fichiers, un par ligne
              <textarea
                rows={2}
                value={form.assetUrls}
                placeholder="https://drive.google.com/…"
                onChange={(e) => set({ assetUrls: e.target.value })}
              />
            </label>
          </details>
        </>
      )}
    </>
  );
}

// Those most campaigns use, before the others are asked for.
const FIRST: SocialNetwork[] = [
  "TIKTOK",
  "INSTAGRAM",
  "WHATSAPP_STATUS",
  "FACEBOOK",
  "YOUTUBE",
  "SNAPCHAT",
];

const BUDGETS = [25_000, 50_000, 80_000, 150_000, 300_000, 500_000];

const packageName = (n: number) =>
  n <= 1 ? "Basique : 1 réseau" : n <= 3 ? "Pro : jusqu’à 3 réseaux" : n <= 6 ? "Premium : jusqu’à 6 réseaux" : "Élite : tous les réseaux";

export function NetworksStep({
  form,
  set,
  quote,
  verified,
}: Props & { quote: Quote | null; verified: boolean }) {
  const [all, setAll] = useState(false);
  const minOf = new Map(quote?.options.map((o) => [o.network, o.minBudget]));
  const rest = (Object.keys(NETWORK_LABELS) as SocialNetwork[]).filter(
    (n) => !FIRST.includes(n),
  );
  const more = all || form.networks.some((n) => rest.includes(n));
  const needed = form.networks.reduce((sum, n) => sum + (minOf.get(n) ?? 0), 0);
  const quick = [
    ...new Set([...(needed ? [needed] : []), ...BUDGETS]),
  ]
    .filter((b) => b >= needed && (verified || b <= UNVERIFIED_MAX))
    .sort((a, b) => a - b)
    .slice(0, 3);

  function toggle(network: SocialNetwork) {
    const chosen = form.networks.includes(network);
    const networks = chosen
      ? form.networks.filter((n) => n !== network)
      : // One network at a time until the identity is checked.
        verified
        ? [...form.networks, network]
        : [network];
    const min = networks.reduce((sum, n) => sum + (minOf.get(n) ?? 0), 0);
    // A budget too small for what was just added follows it.
    set({ networks, budget: chosen ? form.budget : Math.max(form.budget, min) });
  }

  return (
    <>
      <div>
        <h2>Où veux-tu être vu ?</h2>
        <p className="hint">
          {verified ? (
            <>Forfait {packageName(form.networks.length)}.</>
          ) : (
            <>
              Un réseau et {formatFcfa(UNVERIFIED_MAX)} par mois au maximum.{" "}
              <Link href="/identite">Vérifie ton identité</Link> pour en choisir
              plusieurs.
            </>
          )}
        </p>
      </div>
      <div className="choices three networks">
        {[...FIRST, ...(more ? rest : [])].map((n) => (
          <Choice
            key={n}
            title={NETWORK_LABELS[n]}
            hint={minOf.has(n) ? `dès ${formatFcfa(minOf.get(n)!)}` : " "}
            chosen={form.networks.includes(n)}
            onChoose={() => toggle(n)}
          />
        ))}
      </div>
      {!more && (
        <button type="button" className="link start" onClick={() => setAll(true)}>
          Voir les {rest.length} autres réseaux
        </button>
      )}

      <h2>Quel budget ?</h2>
      <div className="budget">
        <label>
          <span className="sr-only">Budget</span>
          <span className="amount-input">
            <input
              type="number"
              inputMode="numeric"
              min={needed || 1}
              max={verified ? undefined : UNVERIFIED_MAX}
              value={form.budget || ""}
              onChange={(e) => set({ budget: Math.floor(Number(e.target.value)) })}
            />
            FCFA
          </span>
        </label>
        <div className="filters" role="group" aria-label="Budgets rapides">
          {quick.map((b) => (
            <button
              key={b}
              type="button"
              aria-pressed={form.budget === b}
              onClick={() => set({ budget: b })}
            >
              {count(b)}
            </button>
          ))}
        </div>
      </div>
      {needed > form.budget && (
        <p className="note pending">
          Il faut au moins {formatFcfa(needed)} pour{" "}
          {form.networks.length > 1 ? "ces réseaux" : "ce réseau"}.{" "}
          <button
            type="button"
            className="link"
            onClick={() => set({ budget: needed })}
          >
            Mettre {formatFcfa(needed)}
          </button>
        </p>
      )}

      {form.networks.length > 0 && (
        <table className="lines">
          <thead>
            <tr>
              <th>Réseau</th>
              <th>Ce que font les créateurs</th>
              <th>Part</th>
              <th>Vues estimées</th>
            </tr>
          </thead>
          <tbody>
            {form.networks.map((n) => {
              const options = contentOptions(form, n);
              const part = quote?.allocation.find((a) => a.network === n);
              return (
                <tr key={n}>
                  <th scope="row">{NETWORK_LABELS[n]}</th>
                  <td>
                    {options.length > 1 ? (
                      <select
                        aria-label={`Ce que font les créateurs sur ${NETWORK_LABELS[n]}`}
                        value={contentTypeOf(form, n)}
                        onChange={(e) =>
                          set({
                            contentTypes: {
                              ...form.contentTypes,
                              [n]: e.target.value as ContentType,
                            },
                          })
                        }
                      >
                        {options.map((t) => (
                          <option key={t} value={t}>
                            {CONTENT_TYPE_LABELS[t]}
                          </option>
                        ))}
                      </select>
                    ) : options.length ? (
                      CONTENT_TYPE_LABELS[options[0]]
                    ) : (
                      <span className="hint warn">Demande un contenu prêt</span>
                    )}
                  </td>
                  <td data-label="Part">{part ? formatFcfa(part.budget) : "–"}</td>
                  <td data-label="Vues estimées">
                    {part ? count(part.estimatedViews) : "–"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );
}

export function BriefStep({
  form,
  set,
  setFiles,
  onBusy,
}: Parameters<typeof ContentStep>[0]) {
  return (
    <>
      <h2>Que doit dire la publication ?</h2>
      <label>
        Le message, en une phrase
        <textarea
          rows={2}
          maxLength={300}
          value={form.keyMessage}
          placeholder="La nouvelle collection wax est arrivée à Lomé."
          onChange={(e) => set({ keyMessage: e.target.value })}
        />
      </label>
      <label>
        Ce que les gens doivent faire
        <input
          maxLength={120}
          value={form.callToAction}
          placeholder="Écris-nous sur WhatsApp"
          onChange={(e) => set({ callToAction: e.target.value })}
        />
      </label>
      <Chips
        label="À montrer"
        usual={["Logo visible", "Prix à l’écran", "Adresse"]}
        value={form.mandatory}
        onChange={(mandatory) => set({ mandatory })}
      />
      <Chips
        label="À éviter"
        usual={["Marque concurrente", "Promesse de prix"]}
        value={form.forbidden}
        onChange={(forbidden) => set({ forbidden })}
      />
      <details className="more-options">
        <summary>
          <span>
            <strong>Plus d’options</strong>
            <span>Durée, ton, langue, musique, exemples, brief vocal</span>
          </span>
        </summary>
        <div className="stack">
          <label className="check">
            <input
              type="checkbox"
              checked={form.faceRequired}
              onChange={(e) => set({ faceRequired: e.target.checked })}
            />
            Le créateur doit montrer son visage
          </label>
          <div className="fields two">
            <label>
              Langue
              <input
                maxLength={40}
                value={form.language}
                onChange={(e) => set({ language: e.target.value })}
              />
            </label>
            <label>
              Ton
              <input
                maxLength={100}
                value={form.tone}
                placeholder="Joyeux, simple"
                onChange={(e) => set({ tone: e.target.value })}
              />
            </label>
            <label>
              Durée minimum, en secondes
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={3600}
                value={form.minDuration}
                onChange={(e) => set({ minDuration: e.target.value })}
              />
            </label>
            <label>
              Durée maximum, en secondes
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={3600}
                value={form.maxDuration}
                onChange={(e) => set({ maxDuration: e.target.value })}
              />
            </label>
          </div>
          <label>
            Musique ou son
            <input
              maxLength={200}
              value={form.sound}
              placeholder="Nom ou lien du son"
              onChange={(e) => set({ sound: e.target.value })}
            />
          </label>
          <label>
            Texte à mettre sous la publication
            <textarea
              rows={2}
              maxLength={500}
              value={form.caption}
              onChange={(e) => set({ caption: e.target.value })}
            />
          </label>
          <label>
            Le produit
            <textarea
              rows={2}
              maxLength={500}
              value={form.productDetails}
              placeholder="Nom, prix, où l’acheter, ce qui le rend unique"
              onChange={(e) => set({ productDetails: e.target.value })}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={form.shipsProduct}
              onChange={(e) => set({ shipsProduct: e.target.checked })}
            />
            Je donne un produit aux créateurs
          </label>
          {form.shipsProduct && (
            <label>
              Où récupérer le produit
              <input
                maxLength={300}
                value={form.productPickup}
                onChange={(e) => set({ productPickup: e.target.value })}
              />
            </label>
          )}
          <label>
            Exemples de vidéos, un lien par ligne
            <textarea
              rows={2}
              value={form.examples}
              placeholder="https://www.tiktok.com/…"
              onChange={(e) => set({ examples: e.target.value })}
            />
          </label>
          <Files
            purpose="BRIEF"
            label="Ajouter un brief vocal ou vidéo"
            hint="Explique avec ta voix, comme sur WhatsApp"
            accept="audio/*,video/mp4,video/quicktime,video/webm"
            max={2}
            files={form.briefFiles}
            onChange={(change) => setFiles("briefFiles", change)}
            onBusy={onBusy}
          />
        </div>
      </details>
    </>
  );
}
