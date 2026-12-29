"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  campaignsApi,
  formatFcfa,
  Quote,
  walletApi,
  WalletSummary,
} from "@/lib/api";
import { isToPay, nextStep, packageFor, STEPS } from "@/lib/campaigns";
import { stop } from "@/lib/format";
import { LoadingCard } from "../../loading-card";
import { Icon } from "../../_shell/icons";
import { useRequireUser, useSession } from "../../_shell/session";
import { PageHead } from "../../_ui/page-head";
import { Empty } from "../../_ui/parts";
import { Form, platformsOf, problemOf } from "./form";
import { Estimate, Preview } from "./parts";
import { PayStep } from "./pay-step";
import { BriefStep, ContentStep, GoalStep, NetworksStep } from "./steps";
import { SaveState, useDraft } from "./use-draft";

export default function NewCampaignPage() {
  return (
    <Suspense fallback={<LoadingCard />}>
      <NewCampaign />
    </Suspense>
  );
}

const SAVE_TEXTS: Record<Exclude<SaveState["is"], "refused">, string> = {
  new: "Ton brouillon s’enregistre tout seul",
  saving: "Enregistrement…",
  saved: "Brouillon enregistré à l’instant",
  waiting: "Connexion coupée : on enregistre dès qu’elle revient",
};

/** The address of a step, so that the browser's back button goes one back. */
function writeStep(id: string | null, step: number, push = false) {
  const query = new URLSearchParams(window.location.search);
  if (id) {
    query.delete("corriger");
    query.delete("modele");
    query.set("id", id);
  }
  query.set("etape", String(step));
  window.history[push ? "pushState" : "replaceState"](null, "", `?${query}`);
}

// Creates a campaign in five steps, goes on with a draft (?id=…), or makes a
// refused or finished one again (?corriger=…).
function NewCampaign() {
  const user = useRequireUser();
  const { refreshUnread } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const wanted = Number(params.get("etape"));
  const step = wanted >= 1 && wanted <= 5 ? wanted : 1;

  const { form, set, campaign, setCampaign, state, error, flush, isDirty } =
    useDraft(
      user,
      {
        id: params.get("id"),
        copyOf: params.get("corriger"),
        model: params.get("modele"),
      },
      (c) => {
        const now = Number(new URLSearchParams(window.location.search).get("etape"));
        writeStep(c.id, now || (c.corrects ? 1 : nextStep(c)));
        refreshUnread();
      },
    );
  const [quote, setQuote] = useState<Quote | null>(null);
  const [wallet, setWallet] = useState<WalletSummary | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const top = useRef<HTMLDivElement>(null);

  const verified =
    (user?.profiles.find((p) => p.type === "ADVERTISER")?.level ?? 1) >= 2;

  useEffect(() => {
    if (user) walletApi.summary().then(setWallet, () => {});
  }, [user]);

  const budget = form?.budget ?? 0;
  const platforms = form ? JSON.stringify(platformsOf(form)) : "[]";
  useEffect(() => {
    if (!user) return;
    let live = true;
    const chosen = JSON.parse(platforms) as ReturnType<typeof platformsOf>;
    const timer = setTimeout(() => {
      campaignsApi
        .quote(packageFor(verified ? 10 : 1), budget, chosen)
        .then((q) => live && setQuote(q), () => {});
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [user, verified, budget, platforms]);

  const setFiles = useCallback(
    (
      key: "files" | "briefFiles",
      change: (files: Form["files"]) => Form["files"],
    ) => set((f) => ({ [key]: change(f[key]) })),
    [set],
  );

  function show(next: number) {
    setProblem(null);
    writeStep(null, next, true);
    top.current?.scrollIntoView({ block: "start" });
  }

  if (error) {
    return (
      <div className="page">
        <PageHead title="Nouvelle campagne" />
        <section className="panel">
          <Empty icon="megaphone" title={error}>
            <Link className="button secondary" href="/campaigns">
              Voir mes campagnes
            </Link>
          </Empty>
        </section>
      </div>
    );
  }
  if (!user || !form) return <LoadingCard />;
  if (campaign && !["DRAFT", "PENDING_PAYMENT"].includes(campaign.status) && !isToPay(campaign)) {
    return (
      <div className="page">
        <PageHead title={campaign.title} />
        <section className="panel">
          <Empty icon="check" title="Cette campagne ne se modifie plus">
            <Link className="button" href={`/campaigns/${campaign.id}`}>
              Voir le rapport
            </Link>
          </Empty>
        </section>
      </div>
    );
  }

  /** Goes on, or says what is missing in this step. */
  function go() {
    const missing = uploading
      ? "Attends la fin de l’envoi du fichier"
      : problemOf(step, form!);
    if (missing) {
      setProblem(missing);
      return;
    }
    void flush().catch(() => {});
    show(step + 1);
  }

  async function send() {
    for (const s of [1, 2, 3, 4]) {
      const missing = problemOf(s, form!);
      if (missing) throw new Error(`Étape ${s} : ${missing.toLowerCase()}`);
    }
    // Paid as it was sent, unless something changed since.
    if (campaign && campaign.status !== "DRAFT" && !isDirty()) return campaign;
    const kept = await flush();
    if (kept.status !== "DRAFT") return kept;
    const sent = await campaignsApi.send(kept.id);
    setCampaign(sent);
    return sent;
  }

  const save =
    state.is === "refused" ? `Pas encore enregistré : ${state.why}` : SAVE_TEXTS[state.is];
  const reason = campaign?.corrects?.reason;
  const props = { form, set, setFiles, onBusy: setUploading };
  // Gone as soon as it is put right.
  const shown = uploading || problemOf(step, form) ? problem : null;
  const cost =
    quote?.estimatedViews ? Math.round((budget * 1000) / quote.estimatedViews) : null;

  return (
    <div className="page wizard" ref={top}>
      <PageHead
        title={
          <>
            <span className="wide-only">
              {reason ? "Corriger la campagne" : "Nouvelle campagne"}
            </span>
            <span className="phone-only">{STEPS[step - 1]}</span>
          </>
        }
        hint={
          <>
            <span className="phone-only">Étape {step} sur 5 · </span>
            <span
              role="status"
              className={state.is === "refused" || state.is === "waiting" ? "warn" : undefined}
            >
              {save}
            </span>
          </>
        }
      >
        <button
          type="button"
          className="secondary small"
          onClick={async () => {
            if (isDirty()) await flush().catch(() => {});
            router.push("/campaigns");
          }}
        >
          Quitter
        </button>
      </PageHead>

      <ol className="steps-bar">
        {STEPS.map((name, i) => {
          const n = i + 1;
          return (
            <li
              key={name}
              className={n < step ? "done" : n === step ? "now" : undefined}
              aria-current={n === step ? "step" : undefined}
            >
              {n < step ? (
                <button type="button" className="link" onClick={() => show(n)}>
                  {n}. {name}
                </button>
              ) : (
                <span>
                  {n}. {name}
                </span>
              )}
            </li>
          );
        })}
      </ol>

      {reason && (
        <p className="note refused">
          <strong>Refusée par l’équipe :</strong> {stop(reason)} Corrige ce
          point, puis renvoie-la.
        </p>
      )}

      <div className="split">
        <section className="panel stack">
          {step === 1 && <GoalStep {...props} />}
          {step === 2 && <ContentStep {...props} />}
          {step === 3 && (
            <NetworksStep {...props} quote={quote} verified={verified} />
          )}
          {step === 4 && <BriefStep {...props} />}
          {step === 5 && (
            <PayStep
              form={form}
              wallet={wallet}
              goTo={show}
              send={send}
              onPaid={(c) => {
                // Going back here must not offer to pay again.
                setCampaign({
                  ...c,
                  status: "PENDING_REVIEW",
                  fundedAt: new Date().toISOString(),
                });
                refreshUnread();
                router.push(`/campaigns/${c.id}`);
              }}
            />
          )}
          {shown && (
            <p className="error" role="alert">
              {shown}
            </p>
          )}
          <div className="wizard-foot">
            {step > 1 ? (
              <button
                type="button"
                className="secondary"
                onClick={() => show(step - 1)}
              >
                Retour
              </button>
            ) : (
              <span />
            )}
            {step < 5 && (
              <button type="button" onClick={go}>
                <span>
                  Continuer
                  <span className="wide-only"> : {STEPS[step].toLowerCase()}</span>
                </span>
              </button>
            )}
          </div>
        </section>

        {step === 1 && (
          <section className="panel tint">
            <h2>Combien de temps ?</h2>
            <p>
              Laisse au moins deux semaines : l’équipe valide la campagne, puis
              les créateurs préparent et publient.
            </p>
          </section>
        )}
        {(step === 2 || step === 4) && <Preview form={form} quote={quote} />}
        {step === 3 && (
          <Estimate title="Ton estimation" quote={quote}>
            {cost && <p>soit {formatFcfa(cost)} pour 1 000 vues</p>}
            <dl>
              <div>
                <dt>Budget</dt>
                <dd>{formatFcfa(budget)}</dd>
              </div>
              <div>
                <dt>Ton solde</dt>
                <dd>{wallet ? formatFcfa(wallet.available) : "…"}</dd>
              </div>
            </dl>
            <p className="kept">
              <Icon name="lock" size={18} />
              L’argent reste en séquestre. Il ne part que pour des vues
              vérifiées, le reste te revient.
            </p>
          </Estimate>
        )}
        {step === 5 && (
          <Estimate title="Tu devrais obtenir" quote={quote}>
            <h3>Et après ?</h3>
            <ol>
              <li>L’argent est placé en séquestre</li>
              <li>L’équipe vérifie la campagne</li>
              <li>Les créateurs publient, tu suis les vues</li>
              <li>Le budget non utilisé te revient</li>
            </ol>
          </Estimate>
        )}
      </div>
    </div>
  );
}
