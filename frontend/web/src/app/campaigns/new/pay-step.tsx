"use client";

import { useState } from "react";
import {
  CampaignView,
  formatFcfa,
  NETWORK_LABELS,
  walletApi,
  WalletSummary,
} from "@/lib/api";
import { OBJECTIVES } from "@/lib/campaigns";
import { plural } from "@/lib/format";
import { countryName } from "../../country-select";
import { Form, lines, typedDay } from "./form";
import { Choice } from "./parts";

function contentText(f: Form) {
  if (f.contentCase === "NONE") {
    return f.noAssetsChoice === "STUDIO"
      ? "Créé par le Studio Viewzo"
      : "Créé par les créateurs";
  }
  const files = f.files.length;
  const links = lines(f.assetUrls).length;
  return [files && plural(files, "fichier"), links && plural(links, "lien")]
    .filter(Boolean)
    .join(" et ");
}

/** The last look, then the payment. */
export function PayStep({
  form,
  wallet,
  goTo,
  send,
  onPaid,
}: {
  form: Form;
  wallet: WalletSummary | null;
  goTo: (step: number) => void;
  /** Saves and sends the campaign, ready to be paid. */
  send: () => Promise<CampaignView>;
  onPaid: (c: CampaignView) => void;
}) {
  const available = wallet?.available ?? 0;
  const enough = available >= form.budget;
  const [chosen, setChosen] = useState<"WALLET" | "MOBILE_MONEY" | null>(null);
  const method = enough ? (chosen ?? "WALLET") : "MOBILE_MONEY";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rows: [string, string, number][] = [
    [
      "But",
      `${OBJECTIVES[form.objective].title}, ${form.countries.map(countryName).join(", ")}`,
      1,
    ],
    ["Dates", `${typedDay(form.startsAt)} au ${typedDay(form.endsAt)}`, 1],
    ["Contenu", contentText(form) || "À ajouter", 2],
    ["Réseaux", form.networks.map((n) => NETWORK_LABELS[n]).join(", "), 3],
    ["Budget", formatFcfa(form.budget), 3],
    ["Message", form.keyMessage, 4],
  ];

  async function pay() {
    setBusy(true);
    setError(null);
    try {
      const campaign = await send();
      const result = await walletApi.payCampaign(campaign.id, method);
      if ("checkoutUrl" in result && result.checkoutUrl) {
        window.location.assign(result.checkoutUrl);
        return;
      }
      onPaid(campaign);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <h2>Tout est bon ?</h2>
      <dl className="check-list">
        {rows.map(([name, value, step]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
            <button
              type="button"
              className="link"
              aria-label={`Modifier : ${name}`}
              onClick={() => goTo(step)}
            >
              Modifier
            </button>
          </div>
        ))}
      </dl>
      <h2>Payer avec</h2>
      <div className="choices one">
        {enough && (
          <Choice
            icon="wallet"
            title="Mon solde"
            hint={`${formatFcfa(available)}, il restera ${formatFcfa(available - form.budget)}`}
            chosen={method === "WALLET"}
            onChoose={() => setChosen("WALLET")}
          />
        )}
        <Choice
          icon="card"
          title="Mobile Money"
          hint="Tu confirmes sur ton téléphone"
          chosen={method === "MOBILE_MONEY"}
          onChoose={() => setChosen("MOBILE_MONEY")}
        />
      </div>
      {wallet && !enough && available > 0 && (
        <p className="hint">
          Ton solde de {formatFcfa(available)} ne suffit pas pour cette campagne.
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="coral" disabled={busy || !wallet} onClick={pay}>
        {busy ? "Un instant…" : `Payer ${formatFcfa(form.budget)}`}
      </button>
    </>
  );
}
