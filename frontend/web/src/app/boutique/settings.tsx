"use client";

import { FormEvent, ReactNode, useState } from "react";
import { OwnShop, sellerMarketApi } from "@/lib/api";
import { CountrySelect } from "../country-select";
import { Switch } from "../_ui/switch";
import { ShopPoster } from "../marche/shop-poster";
import { OnePhoto } from "./photos";
import styles from "./boutique.module.css";

/** The shop's page: who it is, what buyers need to know, the delivery. */
export function ShopSettings({
  shop,
  country,
  onSaved,
}: {
  shop: OwnShop | null;
  country: string;
  onSaved: (shop: OwnShop) => void;
}) {
  const [form, setForm] = useState({
    name: shop?.name ?? "",
    slug: shop?.slug ?? "",
    tagline: shop?.tagline ?? "",
    description: shop?.description ?? "",
    country: shop?.country ?? country,
    city: shop?.city ?? "",
    address: shop?.address ?? "",
    whatsapp: shop?.whatsapp ?? "",
    tiktok: shop?.tiktok ?? "",
    hours: shop?.hours ?? "",
    deliveryInfo: shop?.deliveryInfo ?? "",
    deliveryDelay: shop?.deliveryDelay ?? "",
    exchangePolicy: shop?.exchangePolicy ?? "",
    pickupAddress: shop?.pickupAddress ?? "",
  });
  const [logo, setLogo] = useState(
    shop?.logoId ? { id: shop.logoId, url: shop.logoUrl! } : null,
  );
  const [cover, setCover] = useState(
    shop?.coverId ? { id: shop.coverId, url: shop.coverUrl! } : null,
  );
  const [zedeka, setZedeka] = useState(shop?.zedeka ?? false);
  const [pickup, setPickup] = useState(
    shop?.pickupLatitude != null && shop.pickupLongitude != null
      ? { latitude: shop.pickupLatitude, longitude: shop.pickupLongitude }
      : null,
  );
  const [locating, setLocating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [poster, setPoster] = useState(false);

  type Field = keyof typeof form;
  const set = (key: Field, value: string) => {
    setSaved(false);
    setForm((f) => ({ ...f, [key]: value }));
  };
  const field = (key: Field, max: number) => ({
    value: form[key],
    maxLength: max,
    onChange: (e: { target: { value: string } }) => set(key, e.target.value),
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    const text = (key: Field) => form[key].trim() || null;
    try {
      const result = await sellerMarketApi.saveShop({
        name: form.name,
        slug: form.slug || undefined,
        tagline: text("tagline"),
        description: text("description"),
        logoId: logo?.id ?? null,
        coverId: cover?.id ?? null,
        country: form.country,
        city: text("city"),
        address: text("address"),
        whatsapp: form.whatsapp,
        tiktok: text("tiktok"),
        hours: text("hours"),
        deliveryInfo: text("deliveryInfo"),
        deliveryDelay: text("deliveryDelay"),
        exchangePolicy: text("exchangePolicy"),
        ...(shop?.zedekaAvailable
          ? {
              zedeka,
              pickupAddress: text("pickupAddress"),
              pickupLatitude: pickup?.latitude ?? null,
              pickupLongitude: pickup?.longitude ?? null,
            }
          : {}),
      });
      setForm((f) => ({ ...f, slug: result.slug }));
      setSaved(true);
      onSaved(result);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function locate() {
    if (!navigator.geolocation) {
      setError("Ton navigateur ne donne pas ta position.");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        setPickup({
          latitude: Math.round(pos.coords.latitude * 1e6) / 1e6,
          longitude: Math.round(pos.coords.longitude * 1e6) / 1e6,
        });
      },
      () => {
        setLocating(false);
        setError(
          "Position refusée : autorise-la dans ton navigateur, à ta boutique, puis réessaie.",
        );
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  }

  return (
    <form className={styles.settings} onSubmit={submit}>
      <Part title="Ta boutique">
        <div className="fields two">
          <OnePhoto label="Logo" photo={logo} onChange={setLogo} />
          <OnePhoto label="Couverture" photo={cover} onChange={setCover} wide />
        </div>
        <label>
          Nom
          <input
            {...field("name", 60)}
            placeholder="Mode & Beauté Lomé"
            minLength={2}
            required
          />
        </label>
        <label>
          Lien de ta page
          <span className={styles.slug}>
            <span>viewzo.app/b/</span>
            <input
              value={form.slug}
              onChange={(e) =>
                set(
                  "slug",
                  e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""),
                )
              }
              placeholder="choisi avec le nom"
              maxLength={40}
              pattern="[a-z0-9](?:[a-z0-9\-]{1,38}[a-z0-9])?"
            />
          </span>
          {shop && form.slug !== shop.slug && (
            <small className="hint">
              L’ancien lien ne marchera plus : change-le aussi dans ta bio.
            </small>
          )}
        </label>
        <label>
          Ce que tu vends, en une ligne
          <input
            {...field("tagline", 80)}
            placeholder="Robes, sacs et chaussures à Lomé"
          />
        </label>
        <label>
          Présentation
          <textarea
            {...field("description", 1500)}
            rows={3}
            placeholder="Ton histoire, tes matières, ce qui te rend différent…"
          />
        </label>
      </Part>

      <Part title="Où te trouver">
        <div className="fields two">
          <label>
            Pays
            <CountrySelect
              value={form.country}
              onChange={(c) => set("country", c)}
              required
            />
          </label>
          <label>
            Ville
            <input {...field("city", 60)} placeholder="Lomé" />
          </label>
        </div>
        <label>
          Adresse
          <input
            {...field("address", 160)}
            placeholder="Marché d’Adawlato, boutique 12"
          />
        </label>
        <div className="fields two">
          <label>
            WhatsApp
            <input
              {...field("whatsapp", 24)}
              type="tel"
              placeholder="+228 90 00 00 00"
              required
            />
            <small className="hint">Les acheteurs t’écrivent ici.</small>
          </label>
          <label>
            Compte TikTok
            <input {...field("tiktok", 25)} placeholder="@maboutique" />
          </label>
        </div>
      </Part>

      <Part
        title="Ce que l’acheteur veut savoir"
        hint="Affiché sur ta page et sur chaque produit. Laisse vide ce qui ne s’applique pas."
      >
        <label>
          Horaires
          <input
            {...field("hours", 160)}
            placeholder="Du lundi au samedi, de 9 h à 18 h"
          />
        </label>
        <div className="fields two">
          <label>
            Livraison
            <input
              {...field("deliveryInfo", 200)}
              placeholder="1 000 FCFA à Lomé"
            />
          </label>
          <label>
            Délai
            <input
              {...field("deliveryDelay", 80)}
              placeholder="Le jour même avant midi"
            />
          </label>
        </div>
        <label>
          Échange
          <input
            {...field("exchangePolicy", 200)}
            placeholder="Sous 3 jours, article non porté"
          />
        </label>
      </Part>

      {shop?.zedekaAvailable && (
        <Part title="Livraison Zedeka à Lomé">
          <div className="switch-line">
            <div>
              <strong>Proposer la livraison</strong>
              <small className="muted">
                Tu confirmes chaque commande. Le livreur vient chercher le
                colis, encaisse en espèces, et le prix du produit arrive sur ton
                solde Viewzo.
              </small>
            </div>
            <Switch
              label="Livraison Zedeka"
              checked={zedeka}
              onChange={(on) => {
                setZedeka(on);
                setSaved(false);
              }}
            />
          </div>
          {zedeka && (
            <>
              <label>
                Où le livreur vient chercher les colis
                <input
                  {...field("pickupAddress", 200)}
                  placeholder="Grand marché, porte 3, boutique 12"
                  required
                />
              </label>
              <button
                type="button"
                className="secondary"
                onClick={locate}
                disabled={locating}
              >
                {locating
                  ? "Recherche de ta position…"
                  : pickup
                    ? "Position enregistrée : la refaire"
                    : "Donner la position de ma boutique"}
              </button>
              <small className="hint">
                Fais-le depuis ta boutique : le livreur vient à cette position.
              </small>
            </>
          )}
        </Part>
      )}

      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      {saved && (
        <p className="note paid" role="status">
          Boutique enregistrée.
        </p>
      )}
      <div className="actions">
        <button disabled={busy}>
          {busy
            ? "Enregistrement…"
            : shop
              ? "Enregistrer"
              : "Ouvrir ma boutique"}
        </button>
        {shop && (
          <button
            type="button"
            className="secondary"
            onClick={() => setPoster(true)}
          >
            QR à imprimer
          </button>
        )}
      </div>
      {poster && shop && (
        <ShopPoster
          name={shop.name}
          slug={shop.slug}
          onClose={() => setPoster(false)}
        />
      )}
    </form>
  );
}

function Part({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section className="panel stack">
      <div>
        <h2>{title}</h2>
        {hint && <p className="muted">{hint}</p>}
      </div>
      {children}
    </section>
  );
}
