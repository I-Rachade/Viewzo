"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  FormEvent,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  CONDITION_LABELS,
  formatFcfa,
  MarketCategory,
  MarketInquiry,
  marketApi,
  OwnShop,
  OwnShopStats,
  ProductCondition,
  SellerLive,
  SellerProduct,
  sellerMarketApi,
  Variant,
  BookableCreator,
  BookingWindow,
  WEEKDAYS,
} from "@/lib/api";
import { CountrySelect } from "../country-select";
import { LoadingCard } from "../loading-card";
import { isOff, OFF_TEXT } from "../marche/market-parts";
import { DeliveryLine } from "../marche/delivery-parts";
import { useRequireUser } from "../_shell/session";
import { shrinkPhoto } from "./shrink";
import styles from "./boutique.module.css";

type Tab = "boutique" | "produits" | "lives" | "commandes";

const DATE = new Intl.DateTimeFormat("fr-FR", {
  dateStyle: "medium",
  timeStyle: "short",
});

export default function BoutiquePage() {
  return (
    <Suspense fallback={<LoadingCard />}>
      <Boutique />
    </Suspense>
  );
}

// The seller's side of the Marché: the shop, its products, and the orders
// buyers started with a code.
function Boutique() {
  const user = useRequireUser();
  const params = useSearchParams();
  const router = useRouter();
  const [shop, setShop] = useState<OwnShop | null | undefined>(undefined);
  const [stats, setStats] = useState<OwnShopStats | null>(null);
  const [off, setOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asked = params.get("tab") as Tab | null;
  const tab: Tab =
    shop && asked && ["produits", "lives", "commandes"].includes(asked)
      ? asked
      : "boutique";

  const reload = useCallback(
    () =>
      sellerMarketApi
        .shop()
        .then((r) => {
          setShop(r.shop);
          setStats(r.stats);
        })
        .catch((e) => {
          if (isOff(e)) setOff(true);
          else setError((e as Error).message);
        }),
    [],
  );

  useEffect(() => {
    if (user) reload();
  }, [user, reload]);

  if (!user) return <LoadingCard />;
  if (off) {
    return (
      <div className="card">
        <h1>Ma boutique</h1>
        <p>{OFF_TEXT}</p>
        <Link className="button secondary" href="/dashboard">
          Tableau de bord
        </Link>
      </div>
    );
  }
  if (!user.profiles.some((p) => p.type === "ADVERTISER")) {
    return (
      <div className="card">
        <h1>Ma boutique</h1>
        <p>
          Active le profil Annonceur pour ouvrir ta boutique sur le Marché
          Viewzo.
        </p>
        <Link className="button" href="/dashboard">
          Activer le profil
        </Link>
      </div>
    );
  }
  if (shop === undefined) {
    return error ? <p className="error">{error}</p> : <LoadingCard />;
  }

  const link =
    shop &&
    `${typeof window === "undefined" ? "" : window.location.origin}/b/${shop.slug}`;

  return (
    <div className={styles.wrap}>
      <div className="card wide">
        <div className={styles.head}>
          <div>
            <h1>{shop ? shop.name : "Ouvre ta boutique"}</h1>
            <p className="hint">
              {shop
                ? "Tes produits sur le Marché Viewzo. Les acheteurs reçoivent un code et t’écrivent sur WhatsApp."
                : "Gratuit. Une page à ton nom, tes produits sur le Marché, et un lien à mettre dans ta bio TikTok ou ton statut WhatsApp."}
            </p>
          </div>
          {shop && (
            <Link className="button secondary" href={`/b/${shop.slug}`}>
              Voir ma page
            </Link>
          )}
        </div>
        {shop?.suspendedAt && (
          <p className="error">
            Boutique suspendue par l’équipe : {shop.suspendReason}. Elle
            n’apparaît plus sur le Marché.
          </p>
        )}
        {shop && stats && (
          <div className="stats">
            <div>
              <strong>{stats.published}</strong>
              <small>en ligne sur {stats.products}</small>
            </div>
            <div>
              <strong>{stats.views}</strong>
              <small>vues des produits</small>
            </div>
            <div>
              <strong>{stats.orders30d}</strong>
              <small>commandes en 30 jours</small>
            </div>
          </div>
        )}
        {link && <CopyLink link={link} />}
        {shop && (
          <div className="chips" role="tablist">
            {(
              [
                ["boutique", "Ma boutique"],
                ["produits", "Produits"],
                ["lives", "Lives"],
                ["commandes", "Commandes"],
              ] as [Tab, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                role="tab"
                aria-selected={tab === key}
                className={`chip${tab === key ? " selected" : ""}`}
                onClick={() =>
                  router.replace(
                    key === "boutique" ? "/boutique" : `/boutique?tab=${key}`,
                  )
                }
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {tab === "boutique" && (
        <ShopForm
          shop={shop}
          country={user.country}
          onSaved={(saved, created) => {
            setShop(saved);
            reload();
            if (created) router.replace("/boutique?tab=produits");
          }}
        />
      )}
      {tab === "produits" && <Products onChange={reload} />}
      {tab === "lives" && shop && (
        <Lives defaultTiktok={shop.tiktok ?? ""} />
      )}
      {tab === "commandes" && <Orders />}
    </div>
  );
}

function CopyLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={styles.link}>
      <code>{link.replace(/^https?:\/\//, "")}</code>
      <button
        type="button"
        className="secondary"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(link);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            // Clipboard blocked: the link stays visible to copy by hand.
          }
        }}
      >
        {copied ? "Copié" : "Copier le lien"}
      </button>
    </div>
  );
}

/** One picture, sent at once; returns its id. */
function PhotoPicker({
  label,
  url,
  onPicked,
  wide = false,
}: {
  label: string;
  url: string | null;
  onPicked: (photo: { id: string; url: string }) => void;
  wide?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function pick(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      onPicked(await sellerMarketApi.uploadImage(await shrinkPhoto(file)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }
  return (
    <div className={styles.picker}>
      <span>{label}</span>
      <button
        type="button"
        className={`${styles.photo} ${wide ? styles.wide : ""}`}
        onClick={() => input.current?.click()}
        disabled={busy}
      >
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt="" />
        ) : busy ? (
          "Envoi…"
        ) : (
          "+ Photo"
        )}
      </button>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        onChange={(e) => pick(e.target.files?.[0])}
      />
      {error && <small className="error">{error}</small>}
    </div>
  );
}

function ShopForm({
  shop,
  country,
  onSaved,
}: {
  shop: OwnShop | null;
  country: string;
  onSaved: (shop: OwnShop, created: boolean) => void;
}) {
  const [name, setName] = useState(shop?.name ?? "");
  const [slug, setSlug] = useState(shop?.slug ?? "");
  const [tagline, setTagline] = useState(shop?.tagline ?? "");
  const [description, setDescription] = useState(shop?.description ?? "");
  const [logo, setLogo] = useState(
    shop?.logoId ? { id: shop.logoId, url: shop.logoUrl! } : null,
  );
  const [cover, setCover] = useState(
    shop?.coverId ? { id: shop.coverId, url: shop.coverUrl! } : null,
  );
  const [shopCountry, setCountry] = useState(shop?.country ?? country);
  const [city, setCity] = useState(shop?.city ?? "");
  const [address, setAddress] = useState(shop?.address ?? "");
  const [whatsapp, setWhatsapp] = useState(shop?.whatsapp ?? "");
  const [tiktok, setTiktok] = useState(shop?.tiktok ?? "");
  const [zedeka, setZedeka] = useState(shop?.zedeka ?? false);
  const [pickupAddress, setPickupAddress] = useState(
    shop?.pickupAddress ?? "",
  );
  const [pickup, setPickup] = useState(
    shop?.pickupLatitude != null && shop.pickupLongitude != null
      ? { latitude: shop.pickupLatitude, longitude: shop.pickupLongitude }
      : null,
  );
  const [locating, setLocating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const result = await sellerMarketApi.saveShop({
        name,
        slug: slug || undefined,
        tagline: tagline || null,
        description: description || null,
        logoId: logo?.id ?? null,
        coverId: cover?.id ?? null,
        country: shopCountry,
        city: city || null,
        address: address || null,
        whatsapp,
        tiktok: tiktok || null,
        ...(shop?.zedekaAvailable
          ? {
              zedeka,
              pickupAddress: pickupAddress || null,
              pickupLatitude: pickup?.latitude ?? null,
              pickupLongitude: pickup?.longitude ?? null,
            }
          : {}),
      });
      setSlug(result.slug);
      setSaved(true);
      onSaved(result, !shop);
    } catch (e) {
      setError((e as Error).message);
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
    <form className="card wide" onSubmit={submit}>
      <h2>{shop ? "Ma boutique" : "Ta boutique"}</h2>
      <div className={styles.photos}>
        <PhotoPicker label="Logo" url={logo?.url ?? null} onPicked={setLogo} />
        <PhotoPicker
          label="Photo de couverture"
          url={cover?.url ?? null}
          onPicked={setCover}
          wide
        />
      </div>
      <label>
        Nom de la boutique
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Mode & Beauté Lomé"
          minLength={2}
          maxLength={60}
          required
        />
      </label>
      <label>
        Lien de ta page
        <div className={styles.slug}>
          <span>viewzo.app/b/</span>
          <input
            value={slug}
            onChange={(e) =>
              setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))
            }
            placeholder="choisi à partir du nom"
            maxLength={40}
            pattern="[a-z0-9](?:[a-z0-9\-]{1,38}[a-z0-9])?"
          />
        </div>
      </label>
      <label>
        Ta devise
        <input
          value={tagline}
          onChange={(e) => setTagline(e.target.value)}
          placeholder="Robes, sacs et chaussures à Lomé"
          maxLength={80}
        />
      </label>
      <label>
        Présentation
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={4}
          maxLength={1500}
          placeholder="Ce que tu vends, tes horaires, comment tu livres…"
        />
      </label>
      <div className="row">
        <label>
          Pays
          <CountrySelect value={shopCountry} onChange={setCountry} required />
        </label>
        <label>
          Ville
          <input
            value={city}
            onChange={(e) => setCity(e.target.value)}
            placeholder="Lomé"
            maxLength={60}
          />
        </label>
      </div>
      <label>
        Adresse ou point de retrait
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="Marché d’Adawlato, boutique 12"
          maxLength={160}
        />
      </label>
      <div className="row">
        <label>
          WhatsApp de la boutique
          <input
            type="tel"
            value={whatsapp}
            onChange={(e) => setWhatsapp(e.target.value)}
            placeholder="+228 90 00 00 00"
            required
          />
        </label>
        <label>
          Compte TikTok
          <input
            value={tiktok}
            onChange={(e) => setTiktok(e.target.value)}
            placeholder="@maboutique"
            maxLength={25}
          />
        </label>
      </div>
      <small className="hint">
        Les acheteurs t’écrivent sur ce WhatsApp avec leur code. Tu conviens
        avec eux du paiement et de la livraison.
      </small>
      {shop?.zedekaAvailable && (
        <fieldset className={styles.delivery}>
          <legend>Livraison Zedeka à Lomé</legend>
          <label className="check">
            <input
              type="checkbox"
              checked={zedeka}
              onChange={(e) => setZedeka(e.target.checked)}
            />
            Mes acheteurs de Lomé peuvent se faire livrer par Zedeka
          </label>
          <small className="hint">
            Tu confirmes chaque commande, un livreur Zedeka récupère le colis
            ici et le livre. Il encaisse le produit et la livraison en
            espèces ; le prix du produit arrive sur ton solde Viewzo une fois
            livré.
          </small>
          {zedeka && (
            <>
              <label>
                Point de retrait (adresse et repère)
                <input
                  value={pickupAddress}
                  onChange={(e) => setPickupAddress(e.target.value)}
                  placeholder="Grand marché, porte 3, boutique 12"
                  maxLength={200}
                  required
                />
              </label>
              <div className="actions">
                <button
                  type="button"
                  className="secondary"
                  onClick={locate}
                  disabled={locating}
                >
                  {locating
                    ? "Recherche de ta position…"
                    : pickup
                      ? "Position enregistrée ✓ (mettre à jour)"
                      : "Utiliser ma position actuelle"}
                </button>
              </div>
              <small className="hint">
                Fais-le depuis ta boutique : le livreur vient à cette position.
              </small>
            </>
          )}
        </fieldset>
      )}
      {error && <p className="error">{error}</p>}
      {saved && <p className={styles.ok}>Boutique enregistrée.</p>}
      <button disabled={busy}>
        {busy ? "Enregistrement…" : shop ? "Enregistrer" : "Ouvrir ma boutique"}
      </button>
    </form>
  );
}

function Products({ onChange }: { onChange: () => void }) {
  const [products, setProducts] = useState<SellerProduct[] | null>(null);
  const [categories, setCategories] = useState<MarketCategory[]>([]);
  const [editing, setEditing] = useState<SellerProduct | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(
    () =>
      sellerMarketApi
        .products()
        .then(setProducts)
        .catch((e) => setError((e as Error).message)),
    [],
  );

  useEffect(() => {
    reload();
    marketApi
      .categories()
      .then(setCategories)
      .catch(() => {});
  }, [reload]);

  async function toggle(p: SellerProduct) {
    setError(null);
    try {
      await sellerMarketApi.update(p.id, { published: !p.published });
      await reload();
      onChange();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (editing) {
    return (
      <ProductEditor
        product={editing === "new" ? null : editing}
        categories={categories}
        onDone={() => {
          setEditing(null);
          reload();
          onChange();
        }}
      />
    );
  }

  return (
    <div className="card wide">
      <div className={styles.head}>
        <h2>Produits</h2>
        <button className="coral" onClick={() => setEditing("new")}>
          Ajouter un produit
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {products === null && !error && <div className="skeleton" />}
      {products?.length === 0 && (
        <p>
          Aucun produit. Ajoute ton premier produit avec une photo : il apparaît
          sur le Marché dès que tu le publies.
        </p>
      )}
      <div className={styles.list}>
        {products?.map((p) => (
          <article key={p.id} className={styles.item}>
            <div className={styles.itemPhoto}>
              {p.images[0] ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={p.images[0].url} alt="" />
              ) : (
                "🛍️"
              )}
            </div>
            <div className={styles.itemBody}>
              <strong>{p.name}</strong>
              <span>
                {formatFcfa(p.price)}
                {p.stock !== null ? ` · ${p.stock} en stock` : ""}
              </span>
              <small>
                {p.hiddenAt ? (
                  <span className="pill refused">
                    Retiré par l’équipe : {p.hiddenReason}
                  </span>
                ) : p.published ? (
                  <span className="pill paid">En ligne</span>
                ) : (
                  <span className="pill neutral">Brouillon</span>
                )}{" "}
                {p.views} vue{p.views > 1 ? "s" : ""} · {p.orders} commande
                {p.orders > 1 ? "s" : ""}
              </small>
            </div>
            <div className={styles.itemActions}>
              <button className="secondary" onClick={() => setEditing(p)}>
                Modifier
              </button>
              {!p.hiddenAt && (
                <button className="secondary" onClick={() => toggle(p)}>
                  {p.published ? "Retirer" : "Publier"}
                </button>
              )}
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

const CONDITIONS = Object.keys(CONDITION_LABELS) as ProductCondition[];

function ProductEditor({
  product,
  categories,
  onDone,
}: {
  product: SellerProduct | null;
  categories: MarketCategory[];
  onDone: () => void;
}) {
  const [name, setName] = useState(product?.name ?? "");
  const [price, setPrice] = useState(product ? String(product.price) : "");
  const [stock, setStock] = useState(
    product?.stock != null ? String(product.stock) : "",
  );
  const [description, setDescription] = useState(product?.description ?? "");
  const [categoryId, setCategoryId] = useState(product?.categoryId ?? "");
  const [condition, setCondition] = useState<ProductCondition | "">(
    product?.condition ?? "NEW",
  );
  const [images, setImages] = useState(product?.images ?? []);
  const [variants, setVariants] = useState<Variant[]>(product?.variants ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(publish: boolean) {
    setBusy(true);
    setError(null);
    try {
      const body = {
        name,
        price: Number(price),
        stock: stock === "" ? null : Number(stock),
        description: description || null,
        categoryId: categoryId || null,
        condition: condition || null,
        images: images.map((i) => i.id),
        variants: variants
          .map((v) => ({ name: v.name.trim(), values: v.values }))
          .filter((v) => v.name && v.values.length),
        published: publish,
      };
      if (product) await sellerMarketApi.update(product.id, body);
      else await sellerMarketApi.create(body);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!product || !window.confirm("Supprimer ce produit ?")) return;
    setBusy(true);
    try {
      await sellerMarketApi.remove(product.id);
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    save(true);
  }

  return (
    <form className="card wide" onSubmit={submit}>
      <div className={styles.head}>
        <h2>{product ? "Modifier le produit" : "Nouveau produit"}</h2>
        <button type="button" className="secondary" onClick={onDone}>
          Annuler
        </button>
      </div>

      <div className={styles.photos}>
        {images.map((img, i) => (
          <div key={img.id} className={styles.picker}>
            <span>{i === 0 ? "Photo principale" : `Photo ${i + 1}`}</span>
            <div className={styles.photo}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={img.url} alt="" />
              <button
                type="button"
                className={styles.removePhoto}
                aria-label="Retirer la photo"
                onClick={() =>
                  setImages((list) => list.filter((x) => x.id !== img.id))
                }
              >
                ×
              </button>
            </div>
          </div>
        ))}
        {images.length < 8 && (
          <PhotoPicker
            label={images.length ? "Ajouter" : "Photo principale"}
            url={null}
            onPicked={(photo) => setImages((list) => [...list, photo])}
          />
        )}
      </div>

      <label>
        Nom du produit
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Robe en pagne wax"
          minLength={2}
          maxLength={120}
          required
        />
      </label>
      <div className="row">
        <label>
          Prix (FCFA)
          <input
            type="number"
            inputMode="numeric"
            min={0}
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            required
          />
        </label>
        <label>
          Stock
          <input
            type="number"
            inputMode="numeric"
            min={0}
            value={stock}
            onChange={(e) => setStock(e.target.value)}
            placeholder="Illimité"
          />
        </label>
      </div>
      <div className="row">
        <label>
          Catégorie
          <select
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
          >
            <option value="">Choisir…</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.emoji} {c.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          État
          <select
            value={condition}
            onChange={(e) =>
              setCondition(e.target.value as ProductCondition | "")
            }
          >
            <option value="">Non précisé</option>
            {CONDITIONS.map((c) => (
              <option key={c} value={c}>
                {CONDITION_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        Description
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={4}
          maxLength={2000}
          placeholder="Matière, tailles disponibles, délai…"
        />
      </label>

      <div className={styles.variants}>
        <span>Options (taille, couleur…)</span>
        {variants.map((v, i) => (
          <div key={i} className="row">
            <input
              value={v.name}
              onChange={(e) =>
                setVariants((list) =>
                  list.map((x, j) =>
                    j === i ? { ...x, name: e.target.value } : x,
                  ),
                )
              }
              placeholder="Taille"
              maxLength={30}
              aria-label="Nom de l’option"
            />
            <input
              defaultValue={v.values.join(", ")}
              onChange={(e) =>
                setVariants((list) =>
                  list.map((x, j) =>
                    j === i
                      ? {
                          ...x,
                          values: e.target.value
                            .split(",")
                            .map((s) => s.trim())
                            .filter(Boolean),
                        }
                      : x,
                  ),
                )
              }
              placeholder="S, M, L"
              aria-label="Valeurs, séparées par des virgules"
            />
            <button
              type="button"
              className="secondary"
              aria-label="Retirer l’option"
              onClick={() =>
                setVariants((list) => list.filter((_, j) => j !== i))
              }
            >
              ×
            </button>
          </div>
        ))}
        {variants.length < 3 && (
          <button
            type="button"
            className="secondary"
            onClick={() =>
              setVariants((list) => [...list, { name: "", values: [] }])
            }
          >
            + Ajouter une option
          </button>
        )}
      </div>

      <small className="hint">
        Pour publier sur le Marché : au moins une photo et une catégorie.
      </small>
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button disabled={busy}>
          {busy ? "Enregistrement…" : "Publier sur le Marché"}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => save(false)}
        >
          Garder en brouillon
        </button>
        {product && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={remove}
          >
            Supprimer
          </button>
        )}
      </div>
    </form>
  );
}

function Orders() {
  const [orders, setOrders] = useState<MarketInquiry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(
    () =>
      sellerMarketApi
        .orders()
        .then(setOrders)
        .catch((e) => setError((e as Error).message)),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function act(o: MarketInquiry, cancel: boolean) {
    if (
      cancel &&
      !window.confirm(`Annuler la livraison Zedeka de la commande ${o.code} ?`)
    ) {
      return;
    }
    setBusy(o.id);
    setError(null);
    try {
      if (cancel) await sellerMarketApi.cancelDelivery(o.id);
      else await sellerMarketApi.sendDelivery(o.id);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="card wide">
      <h2>Commandes</h2>
      <p className="hint">
        Chaque fois qu’un acheteur appuie sur « Commander », il reçoit un code
        et t’écrit sur WhatsApp. Retrouve ici ce qu’il a choisi grâce au code.
        S’il a demandé la livraison Zedeka, vérifie ton stock puis confirme :
        un livreur vient chercher le colis.
      </p>
      {error && <p className="error">{error}</p>}
      {orders === null && !error && <div className="skeleton" />}
      {orders?.length === 0 && <p>Aucune commande pour l’instant.</p>}
      {orders && orders.length > 0 && (
        <div className={styles.orderList}>
          {orders.map((o) => (
            <article key={o.id} className={styles.orderCard}>
              <header>
                <strong>{o.code}</strong>
                <span>{formatFcfa(o.unitPrice * o.quantity)}</span>
              </header>
              <p>
                {o.quantity} × {o.name}
                {o.variant ? ` (${o.variant})` : ""}
              </p>
              <small className="hint">
                {DATE.format(new Date(o.createdAt))}
              </small>
              <OrderDelivery
                o={o}
                busy={busy === o.id}
                onSend={() => act(o, false)}
                onCancel={() => act(o, true)}
              />
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

/** The buyer's drop-off point and the Zedeka delivery of one order. */
function OrderDelivery({
  o,
  busy,
  onSend,
  onCancel,
}: {
  o: MarketInquiry;
  busy: boolean;
  onSend: () => void;
  onCancel: () => void;
}) {
  if (!o.deliveryAddress) {
    return <span className="hint">Livraison à voir sur WhatsApp</span>;
  }
  const d = o.delivery;
  const canSend = !d || d.status === "CANCELLED" || d.status === "RELEASED";
  const canCancel = d && (d.status === "PENDING" || d.status === "ACCEPTED");
  return (
    <div className={styles.orderDelivery}>
      <span>
        {o.buyerName} ·{" "}
        <a href={`tel:${o.buyerPhone}`}>{o.buyerPhone}</a>
      </span>
      <span className="hint">
        {o.deliveryAddress}
        {o.deliveryLatitude != null && (
          <>
            {" · "}
            <a
              href={`https://www.google.com/maps?q=${o.deliveryLatitude},${o.deliveryLongitude}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              carte
            </a>
          </>
        )}
      </span>
      {d && (
        <span>
          <DeliveryLine d={d} forShop />
          {d.status !== "CANCELLED" && d.status !== "RELEASED" && (
            <span className="hint">
              {" "}
              Livraison {formatFcfa(d.fee)}, payée par l’acheteur
            </span>
          )}
        </span>
      )}
      {canSend && (
        <button disabled={busy} onClick={onSend}>
          {busy
            ? "Envoi…"
            : d
              ? "Renvoyer à Zedeka"
              : "Confirmer et envoyer à Zedeka"}
        </button>
      )}
      {canCancel && (
        <button className="secondary" disabled={busy} onClick={onCancel}>
          Annuler la livraison
        </button>
      )}
    </div>
  );
}

const LIVE_STATUS: Record<string, [string, string]> = {
  ACCEPTED: ["Prévu", "pending"],
  INVITED: ["Invitation envoyée", "pending"],
  RUNNING: ["En direct", "paid"],
  ENDED: ["Terminé", "neutral"],
  MISSED: ["Non fait", "refused"],
  WITHDRAWN: ["Retiré", "refused"],
  DECLINED: ["Refusé", "refused"],
  CANCELLED: ["Annulé", "refused"],
};

/** Whether a time is less than 24 hours away: a late cancellation. */
function withinADay(iso: string) {
  return new Date(iso).getTime() - Date.now() < 24 * 3600 * 1000;
}

// Lives: "Programmer mon live" on the shop's TikTok, and what each live
// brought in on the Marché.
function Lives({ defaultTiktok }: { defaultTiktok: string }) {
  const [lives, setLives] = useState<SellerLive[] | null>(null);
  const [products, setProducts] = useState<SellerProduct[]>([]);
  const [off, setOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [planning, setPlanning] = useState(false);
  const [booking, setBooking] = useState(false);

  const reload = useCallback(
    () =>
      sellerMarketApi
        .lives()
        .then(setLives)
        .catch((e) => {
          if (isOff(e)) setOff(true);
          else setError((e as Error).message);
        }),
    [],
  );

  useEffect(() => {
    reload();
    sellerMarketApi
      .products()
      .then(setProducts)
      .catch(() => {});
  }, [reload]);

  async function cancelBooking(live: SellerLive) {
    const late =
      live.sessions[0]?.status === "ACCEPTED" && withinADay(live.startsAt);
    if (
      !window.confirm(
        late
          ? "Le live est dans moins de 24 heures : la moitié du prix revient au créateur. Annuler quand même ?"
          : "Annuler cette réservation ? Tu es remboursé en entier.",
      )
    ) {
      return;
    }
    setError(null);
    try {
      await sellerMarketApi.cancelBooking(live.id);
      await reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function setPublic(live: SellerLive) {
    setError(null);
    try {
      await sellerMarketApi.setLivePublic(live.id, !live.public);
      await reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (off) {
    return (
      <div className="card wide">
        <h2>Lives</h2>
        <p>La vente en live n’est pas encore ouverte sur Viewzo.</p>
      </div>
    );
  }
  const visible = products.filter((p) => p.published && p.active && !p.hiddenAt);
  if (booking) {
    return (
      <BookCreator
        products={visible}
        onDone={(created) => {
          setBooking(false);
          if (created) reload();
        }}
      />
    );
  }
  if (planning) {
    return (
      <PlanLive
        defaultTiktok={defaultTiktok}
        products={products.filter(
          (p) => p.published && p.active && !p.hiddenAt,
        )}
        onDone={(created) => {
          setPlanning(false);
          if (created) reload();
        }}
      />
    );
  }
  return (
    <div className="card wide">
      <div className={styles.head}>
        <div>
          <h2>Lives</h2>
          <p className="hint">
            Programme ton live TikTok : il apparaît dans les lives du Marché
            avec tes produits, et chaque « Acheter » pendant le live compte
            pour lui.
          </p>
        </div>
        <div className={styles.itemActions}>
          <button className="coral" onClick={() => setPlanning(true)}>
            Programmer mon live
          </button>
          <button className="secondary" onClick={() => setBooking(true)}>
            Réserver un créateur
          </button>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {lives === null && !error && <div className="skeleton" />}
      {lives?.length === 0 && <p>Aucun live pour l’instant.</p>}
      <div className={styles.list}>
        {lives?.map((l) => (
          <article key={l.id} className={styles.liveItem}>
            <header>
              <strong>{l.title}</strong>
              <span>
                {l.mode === "SELF"
                  ? "Mon live"
                  : l.mode === "BOOKING"
                    ? `Réservé${l.booking?.creator ? ` · ${l.booking.creator}` : ""}`
                    : "Avec des créateurs"}
              </span>
            </header>
            {l.booking && (
              <p className="hint">
                {formatFcfa(l.booking.price)} en séquestre
                {l.sessions[0]?.status === "INVITED" && l.booking.respondBy
                  ? ` · réponse du créateur attendue avant le ${DATE.format(new Date(l.booking.respondBy))}`
                  : ""}
                {l.booking.cost > 0
                  ? ` · ${formatFcfa(l.booking.cost)} payés au créateur`
                  : ""}
                {l.booking.payoutReason ? ` · ${l.booking.payoutReason}` : ""}
                {l.statusReason ? ` · ${l.statusReason}` : ""}
              </p>
            )}
            {l.hiddenAt && (
              <p className="error">
                Retiré du programme par l’équipe : {l.hiddenReason}
              </p>
            )}
            {l.sessions.map((s) => {
              const [label, tone] = LIVE_STATUS[s.status] ?? [
                s.status,
                "neutral",
              ];
              const at = s.startedAt ?? s.scheduledAt;
              return (
                <div key={s.id} className={styles.liveSession}>
                  <span className={`pill ${tone}`}>{label}</span>
                  <span>
                    {at ? DATE.format(new Date(at)) : "Heure à choisir"} ·{" "}
                    <a href={s.tiktokUrl} target="_blank" rel="noreferrer">
                      @{s.tiktokUsername}
                    </a>
                  </span>
                  <small>
                    {s.orders} commande{s.orders > 1 ? "s" : ""} ·{" "}
                    {formatFcfa(s.ordersTotal)} · {s.leads} acheteur
                    {s.leads > 1 ? "s" : ""} en commentaire · {s.reminders}{" "}
                    rappel{s.reminders > 1 ? "s" : ""}
                  </small>
                </div>
              );
            })}
            <div className={styles.itemActions}>
              <Link className="button secondary" href={`/live/${l.id}`}>
                Ouvrir le live
              </Link>
              {l.mode === "BOOKING" &&
                l.status === "ACTIVE" &&
                ["INVITED", "ACCEPTED"].includes(
                  l.sessions[0]?.status ?? "",
                ) && (
                  <button
                    className="secondary"
                    onClick={() => cancelBooking(l)}
                  >
                    Annuler la réservation
                  </button>
                )}
              <label className={styles.inline}>
                <input
                  type="checkbox"
                  checked={l.public}
                  onChange={() => setPublic(l)}
                />
                Afficher dans les lives du Marché
              </label>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

function PlanLive({
  defaultTiktok,
  products,
  onDone,
}: {
  defaultTiktok: string;
  products: SellerProduct[];
  onDone: (created: boolean) => void;
}) {
  const [title, setTitle] = useState("");
  const [at, setAt] = useState("");
  const [tiktok, setTiktok] = useState(defaultTiktok);
  const [chosen, setChosen] = useState<string[]>([]);
  const [publicLive, setPublicLive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await sellerMarketApi.scheduleLive({
        title: title.trim(),
        startsAt: new Date(at).toISOString(),
        tiktokUsername: tiktok.trim() || undefined,
        productIds: chosen,
        public: publicLive,
      });
      onDone(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card wide" onSubmit={submit}>
      <h2>Programmer mon live</h2>
      <p className="hint">
        Sur ton propre compte TikTok. Le jour J, ouvre le live depuis cette
        page : Viewzo lit les commentaires et t’envoie les acheteurs sur
        WhatsApp. Des frais de service sont pris sur ton portefeuille au
        démarrage.
      </p>
      <label>
        Titre du live
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Ex. Nouvelle collection wax"
          minLength={3}
          maxLength={80}
          required
        />
      </label>
      <label>
        Date et heure
        <input
          type="datetime-local"
          value={at}
          onChange={(e) => setAt(e.target.value)}
          required
        />
      </label>
      <label>
        Compte TikTok
        <input
          value={tiktok}
          onChange={(e) => setTiktok(e.target.value)}
          placeholder="@maboutique"
          maxLength={25}
          required
        />
      </label>
      <fieldset className={styles.pick}>
        <legend>Produits mis en avant</legend>
        <p className="hint">
          {chosen.length
            ? `${chosen.length} choisi${chosen.length > 1 ? "s" : ""}`
            : "Aucun choisi : tous tes produits en ligne sont montrés."}
        </p>
        {products.length === 0 && (
          <p>Publie d’abord des produits sur le Marché.</p>
        )}
        {products.map((p) => (
          <label key={p.id} className={styles.inline}>
            <input
              type="checkbox"
              checked={chosen.includes(p.id)}
              onChange={() =>
                setChosen((c) =>
                  c.includes(p.id) ? c.filter((x) => x !== p.id) : [...c, p.id],
                )
              }
            />
            {p.name} · {formatFcfa(p.price)}
          </label>
        ))}
      </fieldset>
      <label className={styles.inline}>
        <input
          type="checkbox"
          checked={publicLive}
          onChange={(e) => setPublicLive(e.target.checked)}
        />
        Afficher dans les lives du Marché
      </label>
      {error && <p className="error">{error}</p>}
      <div className={styles.itemActions}>
        <button type="submit" className="coral" disabled={busy}>
          {busy ? "Enregistrement…" : "Programmer"}
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => onDone(false)}
        >
          Annuler
        </button>
      </div>
    </form>
  );
}


function windowsText(windows: BookingWindow[]) {
  return windows
    .slice(0, 4)
    .map((w) => `${WEEKDAYS[w.day]} ${w.from}–${w.to}`)
    .join(" · ")
    .concat(windows.length > 4 ? " …" : "");
}

// "datetime-local" value two days from now at 18:00, in the browser's zone.
function inTwoDays() {
  const d = new Date(Date.now() + 2 * 24 * 3600 * 1000);
  d.setHours(18, 0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T18:00`;
}

// "Réserver un créateur": pick a creator, then the hour, the length, the
// products. The price goes in escrow until the live is done.
function BookCreator({
  products,
  onDone,
}: {
  products: SellerProduct[];
  onDone: (created: boolean) => void;
}) {
  const [creators, setCreators] = useState<BookableCreator[] | null>(null);
  const [picked, setPicked] = useState<BookableCreator | null>(null);
  const [title, setTitle] = useState("");
  const [at, setAt] = useState(inTwoDays);
  const [hours, setHours] = useState(1);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    sellerMarketApi.creators().then(setCreators, (e) => {
      setCreators([]);
      setError((e as Error).message);
    });
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      await sellerMarketApi.book({
        creatorId: picked.id,
        startsAt: new Date(at).toISOString(),
        hours,
        title: title.trim(),
        productIds: chosen,
      });
      onDone(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!picked) {
    return (
      <div className="card wide">
        <div className={styles.head}>
          <div>
            <h2>Réserver un créateur</h2>
            <p className="hint">
              Un créateur vend tes produits dans son live TikTok. Tu paies
              l’heure depuis ton solde : l’argent reste bloqué jusqu’au live et
              le créateur n’est payé que s’il fait au moins 80 % du temps
              réservé. Annulation gratuite jusqu’à 24 heures avant.
            </p>
          </div>
          <button className="secondary" onClick={() => onDone(false)}>
            Retour
          </button>
        </div>
        {error && <p className="error">{error}</p>}
        {creators === null && <div className="skeleton" />}
        {creators?.length === 0 && !error && (
          <p>Aucun créateur ne prend de réservation dans ton pays pour l’instant.</p>
        )}
        <div className={styles.list}>
          {creators?.map((c) => (
            <article key={c.id} className={styles.liveItem}>
              <header>
                <strong>
                  {c.firstName ?? "Créateur"} · @{c.tiktokUsername}
                </strong>
                <span>{formatFcfa(c.hourlyRate)} / heure</span>
              </header>
              <p className="hint">
                {c.followers.toLocaleString("fr-FR")} abonnés ·{" "}
                {c.livesDone} live{c.livesDone > 1 ? "s" : ""} fait
                {c.livesDone > 1 ? "s" : ""}
              </p>
              <p className="hint">Disponible : {windowsText(c.windows)}</p>
              <div className={styles.itemActions}>
                <button className="coral" onClick={() => setPicked(c)}>
                  Réserver
                </button>
              </div>
            </article>
          ))}
        </div>
      </div>
    );
  }

  const price = picked.hourlyRate * hours;
  return (
    <form className="card wide" onSubmit={submit}>
      <h2>Réserver {picked.firstName ?? `@${picked.tiktokUsername}`}</h2>
      <p className="hint">
        @{picked.tiktokUsername} · {formatFcfa(picked.hourlyRate)} de l’heure ·
        disponible {windowsText(picked.windows)} (heure de son pays). Le
        créateur a 12 heures pour accepter, sinon tu es remboursé.
      </p>
      <label>
        Titre du live
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Ex. Soldes de Noël"
          minLength={3}
          maxLength={80}
          required
        />
      </label>
      <label>
        Date et heure (au moins 24 heures à l’avance)
        <input
          type="datetime-local"
          value={at}
          onChange={(e) => setAt(e.target.value)}
          required
        />
      </label>
      <label>
        Durée
        <select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
          {[1, 2, 3].map((h) => (
            <option key={h} value={h}>
              {h} heure{h > 1 ? "s" : ""}
            </option>
          ))}
        </select>
      </label>
      <fieldset className={styles.pick}>
        <legend>Produits à vendre</legend>
        <p className="hint">
          {chosen.length
            ? `${chosen.length} choisi${chosen.length > 1 ? "s" : ""}`
            : "Aucun choisi : tous tes produits en ligne sont montrés."}
        </p>
        {products.map((p) => (
          <label key={p.id} className={styles.inline}>
            <input
              type="checkbox"
              checked={chosen.includes(p.id)}
              onChange={() =>
                setChosen((c) =>
                  c.includes(p.id) ? c.filter((x) => x !== p.id) : [...c, p.id],
                )
              }
            />
            {p.name} · {formatFcfa(p.price)}
          </label>
        ))}
      </fieldset>
      <p>
        Total : <b>{formatFcfa(price)}</b>, bloqué sur ton solde jusqu’au live.
      </p>
      {error && <p className="error">{error}</p>}
      <div className={styles.itemActions}>
        <button type="submit" className="coral" disabled={busy}>
          {busy ? "Réservation…" : `Réserver · ${formatFcfa(price)}`}
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => setPicked(null)}
        >
          Choisir un autre créateur
        </button>
      </div>
    </form>
  );
}
