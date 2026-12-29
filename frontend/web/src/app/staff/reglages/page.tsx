"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import {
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
};

const activityOf = (key: ModuleKey, a: ModuleActivity) =>
  key === "LIVE_SALES"
    ? `${plural(a.LIVE_SALES.lives, "live ouvert", "lives ouverts")} · ${plural(a.LIVE_SALES.shops, "boutique")}`
    : key === "MARKETPLACE"
      ? `${plural(a.MARKETPLACE.products, "produit")} · ${plural(a.MARKETPLACE.shops, "boutique")}`
      : key === "ZEDEKA"
        ? plural(a.ZEDEKA.deliveries, "colis en route", "colis en route")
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
