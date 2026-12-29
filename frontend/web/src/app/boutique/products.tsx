"use client";

import { useState } from "react";
import {
  formatFcfa,
  MarketCategory,
  SellerProduct,
  sellerMarketApi,
} from "@/lib/api";
import { count, plural } from "@/lib/format";
import { Icon } from "../_shell/icons";
import { useAsk } from "../_ui/ask";
import { Menu } from "../_ui/menu";
import { Modal } from "../_ui/modal";
import { Empty } from "../_ui/parts";
import styles from "./boutique.module.css";
import { ProductForm } from "./product-form";

/** Few enough to order again. */
export const LOW = 10;

type Sort = "orders" | "recent" | "stock";
const SORTS: Record<Sort, string> = {
  orders: "Plus vendus",
  recent: "Plus récents",
  stock: "Stock le plus bas",
};
const ORDER: Record<Sort, (a: SellerProduct, b: SellerProduct) => number> = {
  orders: (a, b) => b.orders - a.orders || b.views - a.views,
  recent: (a, b) => b.createdAt.localeCompare(a.createdAt),
  stock: (a, b) => (a.stock ?? Infinity) - (b.stock ?? Infinity) || 0,
};

const plain = (s: string) =>
  s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

export function ProductThumb({ url }: { url?: string | null }) {
  return (
    <span className="thumb">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" />
      ) : (
        <Icon name="shop" />
      )}
    </span>
  );
}

function Stock({ p }: { p: SellerProduct }) {
  if (p.stock === null) return <>Illimité</>;
  if (p.stock === 0) return <span className="pill refused">Épuisé</span>;
  if (p.stock <= LOW) return <span className="pill pending">{p.stock}</span>;
  return <>{count(p.stock)}</>;
}

export function Products({
  products,
  categories,
  open,
  onChange,
}: {
  products: SellerProduct[] | null;
  categories: MarketCategory[];
  open: boolean;
  onChange: () => Promise<void>;
}) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<Sort>("orders");
  const [editing, setEditing] = useState<SellerProduct | null>(null);
  // Empties the form beside once a product is added.
  const [added, setAdded] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const { ask, dialog } = useAsk();

  async function act(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
      await onChange();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function remove(p: SellerProduct) {
    const yes = await ask({
      title: `Supprimer « ${p.name} » ?`,
      text: "Ses photos et sa page disparaissent. Les commandes déjà reçues restent.",
      action: "Supprimer",
      danger: true,
    });
    if (yes !== null) await act(() => sellerMarketApi.remove(p.id));
  }

  const shown = (products ?? [])
    .filter((p) => plain(p.name).includes(plain(q.trim())))
    .sort(ORDER[sort]);

  return (
    <div className={`split ${styles.catalog}`}>
      <div className="panel table-panel">
        <div className="bar-row">
          <label className="search-box slim">
            <Icon name="search" size={18} />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Chercher un produit"
              aria-label="Chercher un produit"
            />
          </label>
          <select
            value={sort}
            aria-label="Trier"
            onChange={(e) => setSort(e.target.value as Sort)}
          >
            {(Object.keys(SORTS) as Sort[]).map((s) => (
              <option key={s} value={s}>
                {SORTS[s]}
              </option>
            ))}
          </select>
        </div>
        {error && (
          <p className="note refused" role="alert">
            {error}
          </p>
        )}
        {products === null && <div className="skeleton" />}
        {products?.length === 0 && (
          <Empty icon="shop" title="Aucun produit pour l’instant">
            <p>
              Une photo, un nom, un prix : ton premier produit est en ligne en
              une minute.
            </p>
          </Empty>
        )}
        {!!products?.length && shown.length === 0 && (
          <p className="muted">Aucun produit ne porte ce nom.</p>
        )}
        {shown.length > 0 && (
          <div className="table-scroll">
            <table className="lines">
              <thead>
                <tr>
                  <th scope="col">Produit</th>
                  <th scope="col">Prix</th>
                  <th scope="col">Stock</th>
                  <th scope="col">Vues</th>
                  <th scope="col">Commandes</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((p) => (
                  <tr key={p.id}>
                    <th scope="row">
                      <span className="with-thumb">
                        <ProductThumb url={p.images[0]?.url} />
                        <span>
                          {p.name}
                          {p.hiddenAt ? (
                            <small className="under error">
                              Retiré par l’équipe : {p.hiddenReason}
                            </small>
                          ) : (
                            open &&
                            !p.published && (
                              <small className="under">Brouillon</small>
                            )
                          )}
                        </span>
                      </span>
                    </th>
                    <td data-label="Prix">{formatFcfa(p.price)}</td>
                    <td data-label="Stock">
                      <Stock p={p} />
                    </td>
                    <td data-label="Vues">{count(p.views)}</td>
                    <td data-label="Commandes">{count(p.orders)}</td>
                    <td className="end">
                      <span className="line-actions">
                        <button
                          type="button"
                          className="link"
                          onClick={() => setEditing(p)}
                        >
                          Modifier
                        </button>
                        <Menu label={`Autres actions pour ${p.name}`}>
                          {open && !p.hiddenAt && (
                            <button
                              type="button"
                              onClick={() =>
                                act(() =>
                                  sellerMarketApi.update(p.id, {
                                    published: !p.published,
                                  }),
                                )
                              }
                            >
                              {p.published
                                ? "Retirer du Marché"
                                : "Mettre en ligne"}
                            </button>
                          )}
                          {p.stock !== 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                act(() =>
                                  sellerMarketApi.update(p.id, { stock: 0 }),
                                )
                              }
                            >
                              Marquer épuisé
                            </button>
                          )}
                          <button
                            type="button"
                            className="danger-link"
                            onClick={() => remove(p)}
                          >
                            Supprimer
                          </button>
                        </Menu>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {products && products.length > 0 && (
          <p className="hint">
            {plural(products.filter((p) => p.published).length, "produit")} en
            ligne sur {products.length}
          </p>
        )}
      </div>
      <div className={`panel beside ${styles.newProduct}`}>
        <h2>Nouveau produit</h2>
        <ProductForm
          key={added}
          product={null}
          categories={categories}
          open={open}
          onDone={() => {
            setAdded((n) => n + 1);
            void onChange();
          }}
        />
      </div>
      {editing && (
        <Modal title={editing.name} onClose={() => setEditing(null)}>
          <ProductForm
            product={editing}
            categories={categories}
            open={open}
            onDone={() => {
              setEditing(null);
              void onChange();
            }}
          />
        </Modal>
      )}
      {dialog}
    </div>
  );
}
