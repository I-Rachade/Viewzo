"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  BrandCountrySettings,
  BrandSettingGroup,
  BrandSettingSpec,
  brandSettingsApi,
  BrandSettingValues,
  countriesApi,
  formatFcfa,
  ModuleActivity,
  ModuleKey,
  modulesApi,
  PlatformModuleView,
} from "@/lib/api";
import { plural } from "@/lib/format";
import { IconName } from "../../_shell/icons";
import { useSession } from "../../_shell/session";
import { PageHead } from "../../_ui/page-head";
import { Empty, Row } from "../../_ui/parts";
import { Switch } from "../../_ui/switch";
import {
  countryName,
  CountrySelect,
  flagOf,
  reloadAllowedCountries,
  WORLD_COUNTRIES,
} from "../../country-select";
import { LoadingCard } from "../../loading-card";
import { Toast } from "../../toast";
import { useQueue } from "../_sections/use-queue";
import { useMember } from "../_sections/use-staff";

const ICONS: Record<ModuleKey, IconName> = {
  LIVE_SALES: "live",
  MARKETPLACE: "shop",
  ZEDEKA: "truck",
  VIDEO_STUDIO: "play",
  COMPTES_MARQUE: "users",
};

const activityOf = (key: ModuleKey, a: ModuleActivity) =>
  key === "LIVE_SALES"
    ? `${plural(a.LIVE_SALES.lives, "live ouvert", "lives ouverts")} · ${plural(a.LIVE_SALES.shops, "boutique")}`
    : key === "MARKETPLACE"
      ? `${plural(a.MARKETPLACE.products, "produit")} · ${plural(a.MARKETPLACE.shops, "boutique")}`
      : key === "ZEDEKA"
        ? plural(a.ZEDEKA.deliveries, "colis en route", "colis en route")
        : key === "COMPTES_MARQUE"
          ? `${plural(a.COMPTES_MARQUE.orders, "commande")} · ${plural(a.COMPTES_MARQUE.accounts, "compte")}`
          : "Ouvert aux créateurs, annonceurs et prestataires";

/** What stops at once when a module goes off. */
const stops = (key: ModuleKey, a: ModuleActivity): [string, string][] =>
  key === "LIVE_SALES"
    ? [
        ["Lives prévus annulés", String(a.LIVE_SALES.lives)],
        ["Créateurs prévenus", String(a.LIVE_SALES.creators)],
        [
          "Argent en séquestre",
          a.LIVE_SALES.held
            ? `${formatFcfa(a.LIVE_SALES.held)} rendus aux boutiques`
            : "aucun",
        ],
        ...(a.LIVE_SALES.running
          ? ([
              [
                "En direct maintenant",
                `${plural(a.LIVE_SALES.running, "live")}, mené jusqu’à la fin`,
              ],
            ] as [string, string][])
          : []),
      ]
    : key === "MARKETPLACE"
      ? [
          ["Boutiques cachées", String(a.MARKETPLACE.shops)],
          ["Produits cachés", String(a.MARKETPLACE.products)],
          ["Commandes déjà passées", "restent aux boutiques"],
        ]
      : key === "ZEDEKA"
        ? [
            ["Nouvelles livraisons", "plus proposées"],
            ["Colis en route", `${a.ZEDEKA.deliveries}, livrés jusqu’au bout`],
          ]
        : key === "COMPTES_MARQUE"
          ? [
              ["Menus et pages", "cachés aux marques et aux créateurs"],
              ["Commandes en cours", String(a.COMPTES_MARQUE.orders)],
              ["Publications prévues", `${a.COMPTES_MARQUE.posts}, plus libérées`],
              [
                "Argent en séquestre",
                a.COMPTES_MARQUE.held ? `${formatFcfa(a.COMPTES_MARQUE.held)}, reste en séquestre` : "aucun",
              ],
            ]
          : [
            ["Menu Studio vidéo", "caché"],
            ["studio.viewzo.app", "fermé, les montages en cours restent sur l’appareil"],
          ];

export default function SettingsPage() {
  const me = useMember();
  if (!me) return <LoadingCard />;
  return (
    <div className="page">
      <PageHead
        title="Pays et modules"
        hint="Chaque changement est inscrit au journal"
      />
      {me.admin ? (
        <>
          <Modules />
          <Countries />
          <BrandSettings />
        </>
      ) : (
        <section className="panel">
          <Empty icon="lock" title="Réservé aux super-admins" />
        </section>
      )}
    </div>
  );
}

function Modules() {
  const { refreshModules } = useSession();
  const queue = useQueue(modulesApi.all, refreshModules);
  const [activity, setActivity] = useState<ModuleActivity | null>(null);
  const [leaving, setLeaving] = useState<PlatformModuleView | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const count = useCallback(
    () => modulesApi.activity().then(setActivity, () => {}),
    [],
  );
  useEffect(() => {
    void count();
  }, [count]);

  async function set(m: PlatformModuleView, enabled: boolean) {
    let cancelled = 0;
    const done = await queue.act(async () => {
      cancelled = (await modulesApi.set(m.key, enabled)).cancelled ?? 0;
    });
    setLeaving(null);
    void count();
    if (done) {
      setToast(
        enabled
          ? `${m.name} : activé`
          : `${m.name} : désactivé${cancelled ? `, ${plural(cancelled, "live annulé", "lives annulés")}` : ""}`,
      );
    }
  }

  return (
    <div className="split">
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
      <section className="panel">
        <h2>Modules</h2>
        {queue.error && (
          <p className="note refused" role="alert">
            {queue.error}
          </p>
        )}
        {!queue.items && !queue.error && <div className="skeleton" />}
        <ul className="list">
          {queue.items?.map((m) => (
            <Row
              key={m.key}
              icon={ICONS[m.key]}
              tone={m.enabled ? "accent" : "neutral"}
              title={m.name}
              detail={
                m.enabled && activity ? activityOf(m.key, activity) : m.description
              }
            >
              <Switch
                label={m.name}
                checked={m.enabled}
                disabled={queue.busy || !activity}
                // Off asks first: people are at work in there.
                onChange={(on) => (on ? void set(m, true) : setLeaving(m))}
              />
            </Row>
          ))}
        </ul>
      </section>
      {leaving && activity && (
        <section className="panel leaving" aria-live="polite">
          <h2>Désactiver « {leaving.name} » ?</h2>
          <p className="muted">Voici ce qui s’arrête tout de suite.</p>
          <dl className="facts">
            {stops(leaving.key, activity).map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <div className="modal-actions">
            <button
              type="button"
              className="danger"
              disabled={queue.busy}
              onClick={() => void set(leaving, false)}
            >
              Désactiver
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => setLeaving(null)}
            >
              Annuler
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

function Countries() {
  const queue = useQueue(countriesApi.all, reloadAllowedCountries);
  const [code, setCode] = useState("");
  const listed = queue.items?.map((c) => c.code) ?? [];

  function add(e: FormEvent) {
    e.preventDefault();
    void queue.act(async () => {
      await countriesApi.add(code);
      setCode("");
    });
  }

  return (
    <section className="panel">
      <h2>Pays</h2>
      <p className="muted">
        Seuls les pays allumés sont proposés à l’inscription, dans les campagnes
        et dans les filtres. Éteindre un pays ne touche pas aux personnes déjà
        inscrites.
      </p>
      {queue.error && (
        <p className="note refused" role="alert">
          {queue.error}
        </p>
      )}
      {!queue.items && !queue.error && <div className="skeleton" />}
      <div className="country-grid">
        {queue.items?.map((c) => (
          <div key={c.code} className="switch-line">
            <strong>
              <span aria-hidden="true">{flagOf(c.code)}</span>{" "}
              {countryName(c.code)}
            </strong>
            <Switch
              label={countryName(c.code)}
              checked={c.enabled}
              disabled={queue.busy}
              onChange={(on) => void queue.act(() => countriesApi.set(c.code, on))}
            />
          </div>
        ))}
      </div>
      <form className="add-line" onSubmit={add}>
        <label>
          Ouvrir un autre pays
          <CountrySelect
            value={code}
            onChange={setCode}
            options={WORLD_COUNTRIES.filter((c) => !listed.includes(c))}
            emptyLabel="Choisir un pays"
            required
          />
        </label>
        <button className="secondary" disabled={queue.busy || !code}>
          Ajouter
        </button>
      </form>
    </section>
  );
}

const BRAND_GROUPS: [BrandSettingGroup, string][] = [
  ["WINDOWS", "Fenêtres de publication"],
  ["WARMUP", "Échauffement"],
  ["CREATOR_PAY", "Paie des créateurs"],
  ["BRAND_PRICES", "Prix pour les marques"],
  ["ELIGIBILITY", "Qui peut tenir un compte"],
  ["LATE", "Retards"],
  ["HEALTH", "Santé, pauses et garanties"],
  ["PROFILE", "Changements de profil"],
];

const shown = (v: number | number[] | undefined) =>
  Array.isArray(v) ? v.join(", ") : v === undefined ? "" : String(v);

/** "8, 11, 14" → [8, 11, 14]; "400" → 400. Unreadable text stays as NaN for the API to refuse. */
const read = (text: string, spec: BrandSettingSpec) =>
  spec.list
    ? text
        .split(/[,; ]+/)
        .filter(Boolean)
        .map((x) => Number(x))
    : text.trim() === ""
      ? NaN
      : Number(text.trim());

/** Rules and pay of the Comptes Marque module per country (étape 35). */
function BrandSettings() {
  const [data, setData] = useState<Awaited<ReturnType<typeof brandSettingsApi.all>> | null>(null);
  const [picked, setPicked] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(
    () => brandSettingsApi.all().then(setData, (e: Error) => setError(e.message)),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const country = picked || data?.countries[0]?.country || "";
  const current = data?.countries.find((c) => c.country === country);

  return (
    <section className="panel">
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
      <h2>Comptes marque · réglages par pays</h2>
      <p className="muted">
        Fenêtres, paie, prix, plafonds et seuils de garantie. Un pays sans réglage
        propre suit les valeurs du plan. Valables même module éteint, pour préparer
        l’ouverture.
      </p>
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      {!data && !error && <div className="skeleton" />}
      {data && (
        <>
          <label>
            Pays
            <CountrySelect
              value={country}
              onChange={setPicked}
              options={data.countries.map((c) => c.country)}
              emptyLabel="Choisir un pays"
              required
            />
          </label>
          {current && (
            // A new form for each country and each save: it starts from the saved values.
            <BrandCountryForm
              key={`${current.country}:${current.updatedAt ?? ""}`}
              specs={data.specs}
              defaults={data.defaults}
              current={current}
              onSaved={async (message) => {
                await load();
                setToast(message);
              }}
            />
          )}
        </>
      )}
    </section>
  );
}

function BrandCountryForm({
  specs,
  defaults,
  current,
  onSaved,
}: {
  specs: Record<string, BrandSettingSpec>;
  defaults: BrandSettingValues;
  current: BrandCountrySettings;
  onSaved: (message: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(current.values).map(([k, v]) => [k, shown(v)])),
  );
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = countryName(current.country);
  const own = Object.keys(current.overrides);

  async function save(values: BrandSettingValues, message: string) {
    setBusy(true);
    setError(null);
    try {
      await brandSettingsApi.save(current.country, values, reason.trim() || undefined);
      await onSaved(message);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const values: BrandSettingValues = {};
    for (const [k, spec] of Object.entries(specs)) {
      if (draft[k] !== undefined) values[k] = read(draft[k], spec);
    }
    void save(values, `Comptes marque · ${name} : réglages enregistrés`);
  }

  return (
    <form onSubmit={submit}>
      <p className="muted">
        Heure locale : {current.timeZone}.{" "}
        {own.length ? plural(own.length, "réglage propre", "réglages propres") : "Valeurs du plan"}
      </p>
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      {BRAND_GROUPS.map(([group, title]) => (
        <fieldset key={group} className="settings-group">
          <legend>{title}</legend>
          <div className="row">
            {Object.entries(specs)
              .filter(([, spec]) => spec.group === group)
              .map(([key, spec]) => (
                <label key={key}>
                  {spec.label}
                  {spec.unit ? ` (${spec.unit})` : ""}
                  {key in current.overrides && <span className="own"> · propre au pays</span>}
                  <input
                    inputMode={spec.list ? "text" : "numeric"}
                    value={draft[key] ?? ""}
                    onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
                    aria-describedby={`plan-${key}`}
                  />
                  <small id={`plan-${key}`} className="muted">
                    Plan : {shown(defaults[key])}
                  </small>
                </label>
              ))}
          </div>
        </fieldset>
      ))}
      <label>
        Raison du changement (inscrite au journal)
        <input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
      </label>
      <div className="modal-actions">
        <button disabled={busy}>Enregistrer</button>
        <button
          type="button"
          className="secondary"
          disabled={busy || !own.length}
          onClick={() => void save({}, `Comptes marque · ${name} : valeurs du plan remises`)}
        >
          Revenir aux valeurs du plan
        </button>
      </div>
    </form>
  );
}
