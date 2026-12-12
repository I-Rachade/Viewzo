"use client";

import Link from "next/link";
import { FormEvent, useCallback, useState } from "react";
import { CAN_MODERATE, formatFcfa, StaffRole, staffMarketApi } from "@/lib/api";
import { countryName } from "../../country-select";
import { DATE, useQueue } from "./use-queue";

type Tab = "reports" | "shops" | "products" | "lives" | "categories";

const ask = (question: string) => window.prompt(question)?.trim() || null;

// The Marché in the back-office: reports to handle, shops to suspend,
// products to hide, and the categories (super admins).
export function MarketSection({ role }: { role: StaffRole }) {
  const [tab, setTab] = useState<Tab>("reports");
  const canModerate = CAN_MODERATE.includes(role);
  return (
    <>
      <div className="chips">
        {(
          [
            ["reports", "Signalements"],
            ["shops", "Boutiques"],
            ["products", "Produits"],
            ["lives", "Lives"],
            ["categories", "Catégories"],
          ] as [Tab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            className={`chip${tab === key ? " selected" : ""}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "reports" && <Reports canModerate={canModerate} />}
      {tab === "shops" && <Shops canModerate={canModerate} />}
      {tab === "products" && <Products canModerate={canModerate} />}
      {tab === "lives" && <Lives canModerate={canModerate} />}
      {tab === "categories" && <Categories admin={role === "SUPER_ADMIN"} />}
    </>
  );
}

function Reports({ canModerate }: { canModerate: boolean }) {
  const [done, setDone] = useState(false);
  const load = useCallback(() => staffMarketApi.reports(done), [done]);
  const queue = useQueue(load, () => {});
  return (
    <>
      <div className="chips">
        <button
          className={`chip${!done ? " selected" : ""}`}
          onClick={() => setDone(false)}
        >
          À traiter
        </button>
        <button
          className={`chip${done ? " selected" : ""}`}
          onClick={() => setDone(true)}
        >
          Traités
        </button>
      </div>
      {queue.error && <p className="error">{queue.error}</p>}
      {queue.items === null && !queue.error && <div className="skeleton" />}
      {queue.items?.length === 0 && <p>Aucun signalement.</p>}
      {queue.items?.map((r) => (
        <article className="campaign" key={r.id}>
          <header>
            <strong>
              {r.product ? r.product.name : "Boutique"} ·{" "}
              <Link href={`/b/${r.shop.slug}`}>{r.shop.name}</Link>
            </strong>
            <span className="pill neutral">{countryName(r.shop.country)}</span>
          </header>
          <p>« {r.reason} »</p>
          <small>
            {DATE.format(new Date(r.createdAt))}
            {r.product?.hiddenAt ? " · produit déjà retiré" : ""}
          </small>
          {canModerate && !r.resolvedAt && (
            <div className="actions">
              {r.product && !r.product.hiddenAt && (
                <button
                  disabled={queue.busy}
                  onClick={() => {
                    const reason = ask("Raison visible par le vendeur :");
                    if (reason) {
                      queue.act(async () => {
                        await staffMarketApi.hide(r.product!.id, reason);
                        await staffMarketApi.resolve(r.id);
                      });
                    }
                  }}
                >
                  Retirer le produit
                </button>
              )}
              <button
                className="secondary"
                disabled={queue.busy}
                onClick={() => queue.act(() => staffMarketApi.resolve(r.id))}
              >
                Classer sans suite
              </button>
            </div>
          )}
        </article>
      ))}
    </>
  );
}

function Shops({ canModerate }: { canModerate: boolean }) {
  const [status, setStatus] = useState<"active" | "suspended" | undefined>();
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const load = useCallback(
    () => staffMarketApi.shops(status, search || undefined),
    [status, search],
  );
  const queue = useQueue(load, () => {});
  return (
    <>
      <form
        className="filters"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          setSearch(q.trim());
        }}
      >
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Nom ou lien de la boutique"
        />
        <select
          value={status ?? ""}
          onChange={(e) =>
            setStatus(
              (e.target.value || undefined) as
                | "active"
                | "suspended"
                | undefined,
            )
          }
        >
          <option value="">Toutes</option>
          <option value="active">Ouvertes</option>
          <option value="suspended">Suspendues</option>
        </select>
      </form>
      {queue.error && <p className="error">{queue.error}</p>}
      {queue.items === null && !queue.error && <div className="skeleton" />}
      {queue.items?.length === 0 && <p>Aucune boutique.</p>}
      {queue.items?.map((s) => (
        <article className="campaign" key={s.id}>
          <header>
            <strong>
              <Link href={`/b/${s.slug}`}>{s.name}</Link>
              {s.verified ? " ✓" : ""}
            </strong>
            {s.suspendedAt ? (
              <span className="pill refused">Suspendue</span>
            ) : (
              <span className="pill paid">Ouverte</span>
            )}
          </header>
          <p>
            {[s.city, countryName(s.country)].filter(Boolean).join(", ")} ·
            WhatsApp {s.whatsapp}
            {s.ownerPhone ? ` · compte ${s.ownerPhone}` : ""}
          </p>
          <small>
            {s.products} produit{s.products > 1 ? "s" : ""} en ligne ·{" "}
            {s.orders} commande{s.orders > 1 ? "s" : ""}
            {s.openReports
              ? ` · ${s.openReports} signalement${s.openReports > 1 ? "s" : ""} ouvert${s.openReports > 1 ? "s" : ""}`
              : ""}
            {s.suspendReason ? ` · Raison : ${s.suspendReason}` : ""}
          </small>
          {canModerate && (
            <div className="actions">
              <button
                className="secondary"
                disabled={queue.busy}
                onClick={() => {
                  const reason = ask(
                    s.suspendedAt
                      ? "Pourquoi rouvrir la boutique ?"
                      : "Raison de la suspension (visible par le vendeur) :",
                  );
                  if (reason) {
                    queue.act(() =>
                      s.suspendedAt
                        ? staffMarketApi.restore(s.id, reason)
                        : staffMarketApi.suspend(s.id, reason),
                    );
                  }
                }}
              >
                {s.suspendedAt ? "Rouvrir" : "Suspendre"}
              </button>
            </div>
          )}
        </article>
      ))}
    </>
  );
}

function Products({ canModerate }: { canModerate: boolean }) {
  const [status, setStatus] = useState<
    "visible" | "hidden" | "reported" | undefined
  >("visible");
  const load = useCallback(() => staffMarketApi.products(status), [status]);
  const queue = useQueue(load, () => {});
  return (
    <>
      <div className="chips">
        {(
          [
            ["visible", "En ligne"],
            ["reported", "Signalés"],
            ["hidden", "Retirés"],
          ] as ["visible" | "hidden" | "reported", string][]
        ).map(([key, label]) => (
          <button
            key={key}
            className={`chip${status === key ? " selected" : ""}`}
            onClick={() => setStatus(key)}
          >
            {label}
          </button>
        ))}
      </div>
      {queue.error && <p className="error">{queue.error}</p>}
      {queue.items === null && !queue.error && <div className="skeleton" />}
      {queue.items?.length === 0 && <p>Aucun produit.</p>}
      {queue.items?.map((p) => (
        <article className="campaign" key={p.id}>
          <header>
            <strong>
              {p.hiddenAt ? (
                p.name
              ) : (
                <Link href={`/marche/p/${p.id}`}>{p.name}</Link>
              )}
            </strong>
            <span>{formatFcfa(p.price)}</span>
          </header>
          <p>
            <Link href={`/b/${p.shop.slug}`}>{p.shop.name}</Link> ·{" "}
            {countryName(p.shop.country)} · {p.views} vues · {p.orders}{" "}
            commandes
            {p.openReports ? ` · ${p.openReports} signalement(s)` : ""}
          </p>
          {p.hiddenReason && <small>Retiré : {p.hiddenReason}</small>}
          {canModerate && (
            <div className="actions">
              <button
                className="secondary"
                disabled={queue.busy}
                onClick={() => {
                  const reason = ask(
                    p.hiddenAt
                      ? "Pourquoi remettre le produit en ligne ?"
                      : "Raison du retrait (visible par le vendeur) :",
                  );
                  if (reason) {
                    queue.act(() =>
                      p.hiddenAt
                        ? staffMarketApi.show(p.id, reason)
                        : staffMarketApi.hide(p.id, reason),
                    );
                  }
                }}
              >
                {p.hiddenAt ? "Remettre en ligne" : "Retirer"}
              </button>
            </div>
          )}
        </article>
      ))}
    </>
  );
}

function Categories({ admin }: { admin: boolean }) {
  const queue = useQueue(staffMarketApi.categories, () => {});
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState("");

  function add(e: FormEvent) {
    e.preventDefault();
    const position = (queue.items?.length ?? 0) + 1;
    queue.act(async () => {
      await staffMarketApi.createCategory({
        id,
        name,
        emoji: emoji || undefined,
        position,
      });
      setId("");
      setName("");
      setEmoji("");
    });
  }

  return (
    <>
      {queue.error && <p className="error">{queue.error}</p>}
      {queue.items === null && !queue.error && <div className="skeleton" />}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Catégorie</th>
              <th>Produits</th>
              <th>Ordre</th>
              <th>État</th>
            </tr>
          </thead>
          <tbody>
            {queue.items?.map((c) => (
              <tr key={c.id}>
                <td>
                  {c.emoji} {c.name} <small>({c.id})</small>
                </td>
                <td>{c._count.products}</td>
                <td>{c.position}</td>
                <td>
                  {admin ? (
                    <button
                      className="secondary"
                      disabled={queue.busy}
                      onClick={() =>
                        queue.act(() =>
                          staffMarketApi.updateCategory(c.id, {
                            active: !c.active,
                          }),
                        )
                      }
                    >
                      {c.active ? "Masquer" : "Afficher"}
                    </button>
                  ) : c.active ? (
                    "Visible"
                  ) : (
                    "Masquée"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {admin && (
        <form className="inline-form" onSubmit={add}>
          <input
            value={emoji}
            onChange={(e) => setEmoji(e.target.value)}
            placeholder="📚"
            maxLength={8}
            aria-label="Emoji"
            style={{ width: 64 }}
          />
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setId(
                e.target.value
                  .normalize("NFD")
                  .replace(/[̀-ͯ]/g, "")
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, "-")
                  .replace(/^-|-$/g, "")
                  .slice(0, 40),
              );
            }}
            placeholder="Nouvelle catégorie"
            minLength={2}
            maxLength={40}
            required
          />
          <button disabled={queue.busy || id.length < 2}>Ajouter</button>
        </form>
      )}
    </>
  );
}

// The public programme of the lives; moderation takes one out of it.
function Lives({ canModerate }: { canModerate: boolean }) {
  const load = useCallback(() => staffMarketApi.lives(), []);
  const queue = useQueue(load, () => {});
  return (
    <>
      <p className="hint">
        Les lives des boutiques en direct et prévus dans les 7 prochains
        jours, tels que le Marché les montre.
      </p>
      {queue.error && <p className="error">{queue.error}</p>}
      {queue.items === null && !queue.error && <div className="skeleton" />}
      {queue.items?.length === 0 && <p>Aucun live au programme.</p>}
      {queue.items?.map((l) => (
        <article className="campaign" key={l.id}>
          <header>
            <strong>
              {l.title}
              {l.shop && (
                <>
                  {" · "}
                  <Link href={`/b/${l.shop.slug}`}>{l.shop.name}</Link>
                </>
              )}
            </strong>
            {l.hiddenAt ? (
              <span className="pill refused">Retiré</span>
            ) : l.status === "RUNNING" ? (
              <span className="pill paid">En direct</span>
            ) : (
              <span className="pill pending">Prévu</span>
            )}
          </header>
          <p>
            {l.at ? DATE.format(new Date(l.at)) : "Heure à choisir"} ·{" "}
            <a href={l.tiktokUrl} target="_blank" rel="noreferrer">
              @{l.tiktokUsername}
            </a>
            {l.byCreator ? " · live d’un créateur" : " · live de la boutique"}
            {l.shop ? ` · ${countryName(l.shop.country)}` : ""}
          </p>
          {l.hiddenReason && <small>Raison : {l.hiddenReason}</small>}
          {canModerate && (
            <div className="actions">
              <button
                className="secondary"
                disabled={queue.busy}
                onClick={() => {
                  const reason = ask(
                    l.hiddenAt
                      ? "Pourquoi remettre ce live au programme ?"
                      : "Raison du retrait (visible par la boutique) :",
                  );
                  if (reason) {
                    queue.act(() =>
                      l.hiddenAt
                        ? staffMarketApi.showLive(l.liveId, reason)
                        : staffMarketApi.hideLive(l.liveId, reason),
                    );
                  }
                }}
              >
                {l.hiddenAt ? "Remettre au programme" : "Retirer du programme"}
              </button>
            </div>
          )}
        </article>
      ))}
    </>
  );
}
