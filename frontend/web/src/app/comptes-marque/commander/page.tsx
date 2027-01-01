"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import {
  AgeRange,
  BrandContract,
  BrandPlan,
  BrandOrderView,
  brandOrdersApi,
  BrandPricing,
  BrandQuote,
  CreatorGender,
  formatFcfa,
  NETWORK_LABELS,
  walletApi,
  WalletSummary,
} from "@/lib/api";
import {
  ACCOUNT_FORMULAS,
  AGE_LABELS,
  BRAND_NETWORKS,
  emptyForm,
  fitProfiles,
  PLANS,
  fromInput,
  GENDER_LABELS,
  LOGIN_CHOICES,
  MODES,
  ORDER_STEPS,
  OrderForm,
  problemOf,
  toInput,
  USUAL_LANGUAGES,
  USUAL_THEMES,
} from "@/lib/brand-orders";
import { plural } from "@/lib/format";
import { Chips, Choice } from "../../campaigns/new/parts";
import { CountrySelect } from "../../country-select";
import { LoadingCard } from "../../loading-card";
import { NETWORK_ICONS } from "../../_ui/task";
import { Icon } from "../../_shell/icons";
import { useRequireUser } from "../../_shell/session";
import { PageHead } from "../../_ui/page-head";
import { Empty } from "../../_ui/parts";
import { isUnavailable, UNAVAILABLE } from "../unavailable";

export default function OrderPage() {
  return (
    <Suspense fallback={<LoadingCard />}>
      <Order />
    </Suspense>
  );
}

const LAST = ORDER_STEPS.length;

/** Several choices among a few, as toggles. */
function Toggles<T extends string>({
  label,
  labels,
  value,
  onChange,
}: {
  label: string;
  labels: Record<T, string>;
  value: T[];
  onChange: (value: T[]) => void;
}) {
  return (
    <div>
      <p className="field-name">{label}</p>
      <div className="filters wrap" role="group" aria-label={label}>
        {(Object.keys(labels) as T[]).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={value.includes(k)}
            onClick={() =>
              onChange(value.includes(k) ? value.filter((x) => x !== k) : [...value, k])
            }
          >
            {labels[k]}
          </button>
        ))}
      </div>
    </div>
  );
}

// Orders accounts in six steps (?id=… goes on with a draft or an order to pay).
function Order() {
  const user = useRequireUser();
  const router = useRouter();
  const params = useSearchParams();
  const [draft, setForm] = useState<OrderForm | null>(null);
  const [order, setOrder] = useState<BrandOrderView | null>(null);
  const [step, setStep] = useState(1);
  const [pricing, setPricing] = useState<BrandPricing | null>(null);
  const [quote, setQuote] = useState<BrandQuote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [matches, setMatches] = useState<number | null>(null);
  const [contract, setContract] = useState<BrandContract | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [wallet, setWallet] = useState<WalletSummary | null>(null);
  const [method, setMethod] = useState<"WALLET" | "MOBILE_MONEY" | null>(null);
  const [ideas, setIdeas] = useState<{ index: number; list: OrderForm["profiles"] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [off, setOff] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  const id = params.get("id");
  // A new order starts from an empty form until the brand types.
  const form = draft ?? (!id && user ? emptyForm(user.country) : null);

  const fail = (e: unknown) => {
    if (isUnavailable(e)) setOff(true);
    else setProblem((e as Error).message);
  };

  // A draft or an order waiting for its payment, or a new form.
  useEffect(() => {
    if (!user || !id) return;
    brandOrdersApi.get(id).then((o) => {
      setOrder(o);
      setForm(fromInput(o));
      setAgreed(!!o.contractAcceptedAt);
      if (o.status === "PENDING_PAYMENT") setStep(LAST);
    }, fail);
  }, [user, id]);

  useEffect(() => {
    if (!user) return;
    walletApi.summary().then(setWallet, () => {});
    brandOrdersApi.contract().then(setContract, fail);
  }, [user]);

  const country = form?.country;
  useEffect(() => {
    if (country) brandOrdersApi.pricing(country).then(setPricing, fail);
  }, [country]);

  // The server always gives the price.
  const priced = form
    ? JSON.stringify([form.country, form.plan, form.payMode, form.quantity, form.months, form.monthlyBudget, form.salesGoal])
    : "";
  useEffect(() => {
    if (!form) return;
    let live = true;
    const timer = setTimeout(() => {
      brandOrdersApi
        .quote({
          country: form.country,
          plan: form.plan,
          payMode: form.payMode,
          quantity: form.quantity,
          months: form.months,
          ...(form.plan === "TRIAL" ? { monthlyBudget: form.monthlyBudget } : {}),
          ...(form.plan === "SME_PACK" ? { salesGoal: form.salesGoal } : {}),
        })
        .then(
          (q) => live && (setQuote(q), setQuoteError(null)),
          (e) => live && (setQuote(null), setQuoteError((e as Error).message)),
        );
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priced]);

  // How many verified creators fit, shown while the brand narrows.
  const targeted = form
    ? JSON.stringify([form.network, form.country, form.targetCities, form.languages, form.themes, form.genders, form.ageRanges])
    : "";
  useEffect(() => {
    if (!form || step !== 3) return;
    let live = true;
    const timer = setTimeout(() => {
      brandOrdersApi
        .match({ network: form.network, country: form.country, targeting: toInput(form).targeting })
        .then((r) => live && setMatches(r.creators), () => {});
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targeted, step]);

  if (off) {
    return (
      <div className="page">
        <PageHead title="Commander des comptes" />
        <section className="panel">
          <Empty icon="at" title={UNAVAILABLE} />
        </section>
      </div>
    );
  }
  if (!user || !form) return <LoadingCard />;
  if (order && !["DRAFT", "PENDING_PAYMENT"].includes(order.status)) {
    return (
      <div className="page">
        <PageHead title={`Commande ${order.code}`} />
        <section className="panel">
          <Empty icon="check" title="Cette commande ne se modifie plus">
            <Link className="button" href={`/comptes-marque/commandes/${order.id}`}>
              Voir la commande
            </Link>
          </Empty>
        </section>
      </div>
    );
  }

  const set = (change: Partial<OrderForm>) =>
    setForm((f) => ({ ...(f ?? form), ...change }));
  const most = pricing?.maxAccounts[form.plan] ?? 10;
  const modes = pricing?.modes[form.plan] ?? [form.payMode];

  function show(next: number) {
    setProblem(null);
    setStep(next);
    top.current?.scrollIntoView({ block: "start" });
  }

  /** Saves the order as it is: created the first time, updated after. */
  async function save() {
    const input = toInput(form!);
    const kept = order ? await brandOrdersApi.update(order.id, input) : await brandOrdersApi.create(input);
    setOrder(kept);
    if (!order) {
      window.history.replaceState(null, "", `?id=${kept.id}`);
    }
    return kept;
  }

  async function go() {
    const missing = problemOf(step, form!);
    if (missing) return setProblem(missing);
    if (step === 4 && (quoteError || !quote)) return setProblem(quoteError ?? "Prix en cours de calcul");
    setBusy(true);
    try {
      if (step >= 4) await save();
      show(step + 1);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function accept() {
    if (!agreed) return setProblem("Coche la case pour accepter le contrat");
    setBusy(true);
    try {
      const kept = order ?? (await save());
      setOrder(await brandOrdersApi.acceptContract(kept.id, contract!.version, kept.total));
      show(LAST);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function pay(chosen: "WALLET" | "MOBILE_MONEY") {
    setBusy(true);
    setProblem(null);
    try {
      const result = await brandOrdersApi.pay(order!.id, chosen);
      if ("checkoutUrl" in result && result.checkoutUrl) {
        window.location.assign(result.checkoutUrl);
        return;
      }
      router.push(`/comptes-marque/commandes/${order!.id}?paye=1`);
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  }

  async function suggest(index: number) {
    setBusy(true);
    try {
      const list = await brandOrdersApi.profileIdeas({
        brandName: form!.brandName.trim() || "Ma marque",
        network: form!.network,
        niche: form!.niche,
        keywords: toInput(form!).keywords,
        language: form!.language,
        // The account's own city first: places go round the cities in order.
        cities: rotate(toInput(form!).cities, index),
      });
      setIdeas({ index, list });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  // What the brand pays: the price before tax plus the VAT.
  const total = quote?.toPay ?? order?.toPay ?? 0;
  const sectors = pricing?.sectors ?? [];
  const sector = sectors.find((x) => x.key === form.sector);
  const available = wallet?.available ?? 0;
  const enough = available >= total;
  const payWith = enough ? (method ?? "WALLET") : "MOBILE_MONEY";

  return (
    <div className="page wizard" ref={top}>
      <PageHead
        title={
          <>
            <span className="wide-only">Commander des comptes</span>
            <span className="phone-only">{ORDER_STEPS[step - 1]}</span>
          </>
        }
        hint={
          <span className="phone-only">
            Étape {step} sur {LAST}
          </span>
        }
      >
        <Link className="button secondary small" href="/comptes-marque/commandes">
          Quitter
        </Link>
      </PageHead>

      <ol className="steps-bar">
        {ORDER_STEPS.map((name, i) => {
          const n = i + 1;
          return (
            <li
              key={name}
              className={n < step ? "done" : n === step ? "now" : undefined}
              aria-current={n === step ? "step" : undefined}
            >
              {n < step && order?.status !== "PENDING_PAYMENT" ? (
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

      <div className="split">
        <section className="panel stack">
          {step === 1 && (
            <>
              <label>
                Nom de ta marque
                <input
                  maxLength={40}
                  value={form.brandName}
                  placeholder="Il apparaît dans chaque bio : « Partenaire de … »"
                  onChange={(e) => set({ brandName: e.target.value })}
                />
              </label>
              <h2>Quels comptes ?</h2>
              <div className="choices">
                {BRAND_NETWORKS.map((n) => (
                  <Choice
                    key={n}
                    icon={NETWORK_ICONS[n]}
                    title={NETWORK_LABELS[n]}
                    hint={n === "WHATSAPP_STATUS" ? "Statuts tenus par des créateurs de ta ville" : "Compte neuf, à ton nom"}
                    chosen={form.network === n}
                    onChoose={() => set({ network: n })}
                  />
                ))}
              </div>
              {form.network !== "WHATSAPP_STATUS" && (
                <div className="choices">
                  {(["PARTNER", "BRAND_OWNED"] as const).map((k) => (
                    <Choice
                      key={k}
                      title={ACCOUNT_FORMULAS[k].title}
                      hint={ACCOUNT_FORMULAS[k].hint}
                      chosen={form.formula === k}
                      onChoose={() => set({ formula: k })}
                    />
                  ))}
                </div>
              )}
              <p className="hint">Dans tous les cas, ta marque est titulaire des comptes dès leur création.</p>
              <div className="fields two">
                <label>
                  Pays
                  <CountrySelect value={form.country} onChange={(country) => set({ country })} />
                </label>
                <label>
                  Villes
                  <input
                    value={form.cities}
                    placeholder="Lomé, Kara"
                    onChange={(e) => set({ cities: e.target.value })}
                  />
                </label>
                <label>
                  Nombre de comptes
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={most}
                    value={form.quantity}
                    onChange={(e) => {
                      const accounts = Math.max(1, Math.min(most, Math.floor(Number(e.target.value)) || 1));
                      set({ quantity: accounts, profiles: fitProfiles(form, accounts) });
                    }}
                  />
                </label>
                <label>
                  Langue des publications
                  <input
                    maxLength={40}
                    value={form.language}
                    onChange={(e) => set({ language: e.target.value })}
                  />
                </label>
              </div>
              <label>
                Niche
                <input
                  maxLength={80}
                  value={form.niche}
                  placeholder="Mode femme, transfert d’argent, restauration…"
                  onChange={(e) => set({ niche: e.target.value })}
                />
              </label>
              <label>
                Mots-clés, séparés par des virgules
                <input
                  maxLength={300}
                  value={form.keywords}
                  placeholder="pagne, wax, tenue de fête"
                  onChange={(e) => set({ keywords: e.target.value })}
                />
              </label>
              {pricing && (
                <p className="hint">
                  Au plus {plural(pricing.accountsPerCity, "compte")} par réseau et par ville, commandes en cours
                  comprises. Pour plus, ajoute une ville.
                </p>
              )}
              <label>
                Secteur de ta marque
                <select value={form.sector} onChange={(e) => set({ sector: e.target.value })}>
                  <option value="">Choisis…</option>
                  {sectors
                    .filter((x) => x.decision === "ALLOWED" || x.decision === "LICENSED")
                    .map((x) => (
                      <option key={x.key} value={x.key}>
                        {x.label}
                      </option>
                    ))}
                  <optgroup label="Refusés par Viewzo">
                    {sectors
                      .filter((x) => x.decision === "REFUSED" || x.decision === "ON_HOLD")
                      .map((x) => (
                        <option key={x.key} value={x.key} disabled>
                          {x.label}
                          {x.decision === "ON_HOLD" ? " (en attente)" : ""}
                        </option>
                      ))}
                  </optgroup>
                </select>
              </label>
              {sector?.decision === "LICENSED" && (
                <label>
                  Numéro d’agrément
                  <input
                    maxLength={60}
                    value={form.licenseNumber}
                    placeholder="Délivré par la BCEAO ou le ministère des Finances"
                    onChange={(e) => set({ licenseNumber: e.target.value })}
                  />
                </label>
              )}
              <p className="hint">
                Certains secteurs sont refusés pour protéger le public et les créateurs.{" "}
                <Link href="/charte-comptes-marque" target="_blank">
                  Voir la charte et la liste
                </Link>
              </p>
              <h2>E-mail et téléphone des comptes</h2>
              <div className="choices">
                {(["BRAND", "VIEWZO"] as const).map((k) => (
                  <Choice
                    key={k}
                    title={LOGIN_CHOICES[k].title}
                    hint={LOGIN_CHOICES[k].hint}
                    chosen={form.loginChoice === k}
                    onChoose={() => set({ loginChoice: k })}
                  />
                ))}
              </div>
              <p className="hint">
                Ta marque contrôle l’e-mail et le téléphone de chaque compte.
                {form.loginChoice === "BRAND" ? " Tu les indiques à l’étape suivante, un par compte." : ""}
              </p>
            </>
          )}

          {step === 2 && (
            <>
              <h2>Les profils</h2>
              <p className="hint">
                Écris le nom et la bio de chaque compte, ou demande des idées. La mention
                partenaire Viewzo est ajoutée à chaque bio.
              </p>
              {form.profiles.map((p, i) => (
                <fieldset key={i} className="stack">
                  <legend>Compte {i + 1}</legend>
                  <div className="fields">
                    <label>
                      Nom du compte
                      <input
                        maxLength={30}
                        value={p.name}
                        onChange={(e) =>
                          set({ profiles: form.profiles.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })
                        }
                      />
                    </label>
                  </div>
                  <label>
                    Bio
                    <textarea
                      rows={2}
                      maxLength={150}
                      value={p.bio}
                      onChange={(e) =>
                        set({ profiles: form.profiles.map((x, j) => (j === i ? { ...x, bio: e.target.value } : x)) })
                      }
                    />
                  </label>
                  {form.loginChoice === "BRAND" && (
                    <div className="fields two">
                      <label>
                        E-mail de connexion
                        <input
                          type="email"
                          inputMode="email"
                          maxLength={120}
                          value={p.loginEmail ?? ""}
                          placeholder="compte1@ta-marque.com"
                          onChange={(e) =>
                            set({ profiles: form.profiles.map((x, j) => (j === i ? { ...x, loginEmail: e.target.value } : x)) })
                          }
                        />
                      </label>
                      <label>
                        Téléphone de connexion
                        <input
                          type="tel"
                          inputMode="tel"
                          maxLength={20}
                          value={p.loginPhone ?? ""}
                          placeholder="+228 90 00 00 00"
                          onChange={(e) =>
                            set({ profiles: form.profiles.map((x, j) => (j === i ? { ...x, loginPhone: e.target.value } : x)) })
                          }
                        />
                      </label>
                    </div>
                  )}
                  <button type="button" className="secondary small" disabled={busy || !form.niche} onClick={() => suggest(i)}>
                    Proposer avec l’IA
                  </button>
                  {ideas?.index === i && (
                    <div className="choices one">
                      {ideas.list.map((idea) => (
                        <Choice
                          key={idea.name}
                          title={idea.name}
                          hint={idea.bio}
                          chosen={false}
                          onChoose={() => {
                            set({ profiles: form.profiles.map((x, j) => (j === i ? { ...x, name: idea.name, bio: idea.bio } : x)) });
                            setIdeas(null);
                          }}
                        />
                      ))}
                    </div>
                  )}
                </fieldset>
              ))}
            </>
          )}

          {step === 3 && (
            <>
              <h2>Quels créateurs ?</h2>
              <p className="hint">Tout est facultatif. Sans filtre, tous les créateurs vérifiés du pays peuvent postuler.</p>
              <label>
                Villes des créateurs
                <input
                  value={form.targetCities}
                  placeholder="Les mêmes que les comptes"
                  onChange={(e) => set({ targetCities: e.target.value })}
                />
              </label>
              <Chips label="Langues" usual={USUAL_LANGUAGES} value={form.languages} onChange={(languages) => set({ languages })} />
              <Chips label="Thèmes" usual={USUAL_THEMES} value={form.themes} onChange={(themes) => set({ themes })} />
              <Toggles<CreatorGender> label="Genre" labels={GENDER_LABELS} value={form.genders} onChange={(genders) => set({ genders })} />
              <Toggles<AgeRange> label="Âge" labels={AGE_LABELS} value={form.ageRanges} onChange={(ageRanges) => set({ ageRanges })} />
            </>
          )}

          {step === 4 && (
            <>
              <h2>Formule</h2>
              <div className="choices">
                {(Object.keys(PLANS) as BrandPlan[]).map((k) => (
                  <Choice
                    key={k}
                    title={PLANS[k].title}
                    hint={PLANS[k].hint}
                    chosen={form.plan === k}
                    onChoose={() => {
                      const max = pricing?.maxAccounts[k] ?? form.quantity;
                      const quantity = Math.min(form.quantity, max);
                      const allowed = pricing?.modes[k] ?? [];
                      set({
                        plan: k,
                        quantity,
                        profiles: fitProfiles(form, quantity),
                        payMode: allowed.includes(form.payMode) ? form.payMode : (allowed[0] ?? form.payMode),
                      });
                    }}
                  />
                ))}
              </div>
              <h2>Mode de paiement</h2>
              <div className="choices">
                {modes.map((m) => (
                  <Choice key={m} title={MODES[m].title} hint={MODES[m].hint} chosen={form.payMode === m} onChoose={() => set({ payMode: m })} />
                ))}
              </div>
              <div className="fields two">
                <label>
                  Durée, en mois
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={pricing?.maxMonths ?? 12}
                    value={form.months}
                    onChange={(e) => set({ months: Math.max(1, Math.floor(Number(e.target.value)) || 1) })}
                  />
                </label>
                {form.plan === "TRIAL" && (
                  <label>
                    Budget par mois, en FCFA
                    <input
                      type="number"
                      inputMode="numeric"
                      min={pricing?.trialMinimumPerMonth ?? 0}
                      step={5_000}
                      value={form.monthlyBudget}
                      onChange={(e) => set({ monthlyBudget: Math.floor(Number(e.target.value)) || 0 })}
                    />
                  </label>
                )}
                {form.plan === "SME_PACK" && (
                  <label>
                    Objectif de ventes par mois
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      value={form.salesGoal}
                      onChange={(e) => set({ salesGoal: Math.floor(Number(e.target.value)) || 0 })}
                    />
                  </label>
                )}
              </div>
              {quoteError && (
                <p className="error" role="alert">
                  {quoteError}
                </p>
              )}
            </>
          )}

          {step === 5 && (
            <>
              <h2>{contract?.title ?? "Contrat à trois"}</h2>
              <p className="hint">
                Entre toi, le créateur qui tient chaque compte et Viewzo. Tu restes titulaire des comptes dès leur
                création.
              </p>
              <div className="contract-text" tabIndex={0} style={{ maxHeight: 360, overflow: "auto", whiteSpace: "pre-wrap" }}>
                {contract?.text ?? "Chargement…"}
              </div>
              <label className="check">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                J’ai lu et j’accepte le contrat {contract ? `(version ${contract.version})` : ""}
              </label>
            </>
          )}

          {step === LAST && (
            <>
              <h2>Payer avec</h2>
              <div className="choices one">
                {enough && (
                  <Choice
                    icon="wallet"
                    title="Mon solde"
                    hint={`${formatFcfa(available)}, il restera ${formatFcfa(available - total)}`}
                    chosen={payWith === "WALLET"}
                    onChoose={() => setMethod("WALLET")}
                  />
                )}
                <Choice
                  icon="card"
                  title="Mobile Money"
                  hint="Tu confirmes sur ton téléphone"
                  chosen={payWith === "MOBILE_MONEY"}
                  onChoose={() => setMethod("MOBILE_MONEY")}
                />
              </div>
              {wallet && !enough && available > 0 && (
                <p className="hint">Ton solde de {formatFcfa(available)} ne suffit pas pour cette commande.</p>
              )}
              <button type="button" className="coral" disabled={busy || !wallet || !order?.contractAcceptedAt} onClick={() => pay(payWith)}>
                {busy ? "Un instant…" : `Payer ${formatFcfa(total)}`}
              </button>
            </>
          )}

          {problem && (
            <p className="error" role="alert">
              {problem}
            </p>
          )}
          <div className="wizard-foot">
            {step > 1 && order?.status !== "PENDING_PAYMENT" ? (
              <button type="button" className="secondary" onClick={() => show(step - 1)}>
                Retour
              </button>
            ) : (
              <span />
            )}
            {step < 5 && (
              <button type="button" disabled={busy} onClick={go}>
                Continuer<span className="wide-only"> : {ORDER_STEPS[step].toLowerCase()}</span>
              </button>
            )}
            {step === 5 && (
              <button type="button" disabled={busy || !contract} onClick={accept}>
                Accepter et continuer
              </button>
            )}
          </div>
        </section>

        <section className="panel tint">
          <h2>Ta commande</h2>
          <dl>
            <div>
              <dt>Comptes</dt>
              <dd>
                {plural(form.quantity, "compte")} {NETWORK_LABELS[form.network]}
              </dd>
            </div>
            {step === 3 && (
              <div>
                <dt>Créateurs possibles</dt>
                <dd>{matches === null ? "…" : plural(matches, "créateur")}</dd>
              </div>
            )}
            {quote?.lines.map((l) => (
              <div key={l.label}>
                <dt>{l.label}</dt>
                <dd>{formatFcfa(l.amount)}</dd>
              </div>
            ))}
            <div>
              <dt>Total hors taxes</dt>
              <dd>{quote ? formatFcfa(quote.total) : "…"}</dd>
            </div>
            <div>
              <dt>TVA {quote ? `${quote.vatPct} %` : ""}</dt>
              <dd>{quote ? formatFcfa(quote.vat) : "…"}</dd>
            </div>
            <div>
              <dt>À payer, TTC</dt>
              <dd>
                <strong>{quote ? formatFcfa(quote.toPay) : "…"}</strong>
              </dd>
            </div>
          </dl>
          <p className="kept">
            <Icon name="lock" size={18} />
            Le montant hors taxes reste en garantie dans ton portefeuille. Les créateurs ne voient la mission
            qu’après le paiement et la vérification par l’équipe. Si l’équipe refuse, tout te revient, TVA comprise.
            Ce qui n’est pas utilisé te revient 15 jours après la fin, ou quand les dernières publications ont fini de compter leurs vues.
          </p>
        </section>
      </div>
    </div>
  );
}

function rotate<T>(list: T[], by: number) {
  if (!list.length) return list;
  const k = by % list.length;
  return [...list.slice(k), ...list.slice(0, k)];
}
