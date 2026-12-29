"use client";

import { FormEvent, useState } from "react";
import {
  CONDITION_LABELS,
  MarketCategory,
  ProductCondition,
  SellerProduct,
  sellerMarketApi,
} from "@/lib/api";
import { Icon } from "../_shell/icons";
import { Photos } from "./photos";
import styles from "./boutique.module.css";

const CONDITIONS = Object.keys(CONDITION_LABELS) as ProductCondition[];
const digits = (s: string) => s.replace(/\D/g, "").slice(0, 9);

/**
 * Photo, name, price, stock and category are enough to sell; the rest waits
 * under "Plus de détails".
 */
export function ProductForm({
  product,
  categories,
  open,
  onDone,
}: {
  product: SellerProduct | null;
  categories: MarketCategory[];
  // The seller has a shop: without one, products only serve in lives.
  open: boolean;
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
  // The values as typed: "S, M, L".
  const [variants, setVariants] = useState(
    (product?.variants ?? []).map((v) => ({
      name: v.name,
      values: v.values.join(", "),
    })),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const online = product?.published ?? false;

  async function save(publish: boolean) {
    if (publish && !images.length) {
      setError("Ajoute au moins une photo pour mettre en ligne.");
      return;
    }
    if (publish && !categoryId) {
      setError("Choisis une catégorie : c’est là que les acheteurs cherchent.");
      return;
    }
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
          .map((v) => ({
            name: v.name.trim(),
            values: v.values
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
          }))
          .filter((v) => v.name && v.values.length),
        published: publish,
      };
      if (product) await sellerMarketApi.update(product.id, body);
      else await sellerMarketApi.create(body);
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    // A product taken off by the team is only saved.
    void save(open && !product?.hiddenAt);
  }
  const variant = (i: number, change: Partial<(typeof variants)[number]>) =>
    setVariants((list) =>
      list.map((v, j) => (j === i ? { ...v, ...change } : v)),
    );

  return (
    <form className="stack" onSubmit={submit}>
      <Photos value={images} onChange={setImages} />
      <label>
        Nom
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Robe en pagne wax"
          minLength={2}
          maxLength={120}
          required
        />
      </label>
      <div className="fields two">
        <label>
          Prix (FCFA)
          <input
            inputMode="numeric"
            value={price}
            onChange={(e) => setPrice(digits(e.target.value))}
            required
          />
        </label>
        <label>
          Stock
          <input
            inputMode="numeric"
            value={stock}
            onChange={(e) => setStock(digits(e.target.value))}
            placeholder="Illimité"
          />
        </label>
      </div>
      <label>
        Catégorie
        <select
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
        >
          <option value="">Choisir…</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <details className="more-options" open={!!product}>
        <summary>
          <span>
            Plus de détails
            <span>Tailles, état, description</span>
          </span>
        </summary>
        <div className="stack">
          {variants.map((v, i) => (
            <div key={i} className={styles.variant}>
              <input
                value={v.name}
                onChange={(e) => variant(i, { name: e.target.value })}
                placeholder="Taille"
                maxLength={30}
                aria-label="Nom de l’option"
              />
              <input
                value={v.values}
                onChange={(e) => variant(i, { values: e.target.value })}
                placeholder="S, M, L"
                aria-label="Choix, séparés par des virgules"
              />
              <button
                type="button"
                className="icon-button"
                aria-label="Retirer l’option"
                onClick={() =>
                  setVariants((list) => list.filter((_, j) => j !== i))
                }
              >
                <Icon name="close" size={18} />
              </button>
            </div>
          ))}
          {variants.length < 3 && (
            <button
              type="button"
              className="secondary small"
              onClick={() =>
                setVariants((list) => [
                  ...list,
                  { name: list.length ? "Couleur" : "Taille", values: "" },
                ])
              }
            >
              <Icon name="plus" size={16} />
              Une taille, une couleur…
            </button>
          )}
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
          <label>
            Description
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={4}
              maxLength={2000}
              placeholder="Matière, mesures, entretien…"
            />
          </label>
        </div>
      </details>
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      <button disabled={busy}>
        {busy
          ? "Enregistrement…"
          : online || !open || product?.hiddenAt
            ? "Enregistrer"
            : "Mettre en ligne"}
      </button>
      {open && !online && !product?.hiddenAt && (
        <button
          type="button"
          className="secondary"
          disabled={busy || name.trim().length < 2 || !price}
          onClick={() => save(false)}
        >
          Garder en brouillon
        </button>
      )}
    </form>
  );
}
