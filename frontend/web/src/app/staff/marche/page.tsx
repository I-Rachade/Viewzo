"use client";

import Link from "next/link";
import { FormEvent, ReactNode, useCallback, useState } from "react";
import {
  formatFcfa,
  StaffDelivery,
  staffMarketApi,
  StaffMarketReport,
} from "@/lib/api";
import { count, dayTime, nearDay, plural } from "@/lib/format";
import { useSession } from "../../_shell/session";
import { Icon } from "../../_shell/icons";
import { Filters } from "../../_ui/filters";
import { PageHead } from "../../_ui/page-head";
import { Empty } from "../../_ui/parts";
import { Switch } from "../../_ui/switch";
import { Tabs } from "../../_ui/tabs";
import { countryName } from "../../country-select";
import { LoadingCard } from "../../loading-card";
import { DeliveryLine } from "../../marche/delivery-parts";
import { useAsk } from "../_sections/ask";
import { Desk, Facts, StaffSearch, Waiting } from "../_sections/parts";
import { useQueue } from "../_sections/use-queue";
import { useMember } from "../_sections/use-staff";

type Tab =
  | "reports"
  | "shops"
  | "products"
  | "lives"
  | "deliveries"
  | "categories";

const TABS: { key: Tab; label: string }[] = [
  { key: "reports", label: "Signalements" },
  { key: "shops", label: "Boutiques" },
  { key: "products", label: "Produits" },
  { key: "lives", label: "Lives" },
  { key: "deliveries", label: "Livraisons" },
  { key: "categories", label: "Catégories" },
];

export default function StaffMarketPage() {
  const me = useMember();
  const { modules } = useSession();
  const [tab, setTab] = useState<Tab>("reports");
  if (!me) return <LoadingCard />;
  if (!modules.includes("MARKETPLACE")) {
    return (
      <div className="page">
        <PageHead title="Marché" />
        <section className="panel">
          <Empty icon="shop" title="Le Marché est éteint">
            {me.admin && <Link href="/staff/reglages">Ouvrir les modules</Link>}
          </Empty>
        </section>
      </div>
    );
  }
  return (
    <div className="page">
      <PageHead title="Marché" hint="Signalements, boutiques et produits">
        <StaffSearch />
      </PageHead>
      <Tabs label="Marché" tabs={TABS} value={tab} onChange={setTab} />
      {tab === "reports" && <Reports canDecide={me.moderates} />}
      {tab === "shops" && <Shops canDecide={me.moderates} />}
      {tab === "products" && <Products canDecide={me.moderates} />}
      {tab === "lives" && <Lives canDecide={me.moderates} />}
      {tab === "deliveries" && <Deliveries canMark={me.pays} />}
      {tab === "categories" && <Categories canEdit={me.admin} />}
    </div>
  );
}

function Problem({ text }: { text: string | null }) {
  return text ? (
    <p className="note refused" role="alert">
      {text}
    </p>
  ) : null;
}

/** A list once loaded: a table, or a sentence when there is nothing. */
function Table<T>({
  queue,
  empty,
  head,
  children,
}: {
  queue: { items: T[] | null; error: string | null };
  empty: string;
  // An empty name is for the buttons.
  head: string[];
  children: (item: T) => ReactNode;
}) {
  return (
    <>
      <Problem text={queue.error} />
      {!queue.items && !queue.error && <div className="skeleton" />}
      {queue.items?.length === 0 && (
        <section className="panel">
          <Empty icon="shop" title={empty} />
        </section>
      )}
      {!!queue.items?.length && (
        <section className="panel table-panel">
          <table className="lines">
            <thead>
              <tr>
                {head.map((h) => (
                  <th key={h}>
                    {h || <span className="sr-only">Action</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>{queue.items.map(children)}</tbody>
          </table>
        </section>
      )}
    </>
  );
}

/** A name with a line under it. */
function Named({ name, detail }: { name: ReactNode; detail?: ReactNode }) {
  return (
    <span>
      <strong>{name}</strong>
      {detail && <small className="muted under">{detail}</small>}
    </span>
  );
}

function Reports({ canDecide }: { canDecide: boolean }) {
  const [done, setDone] = useState(false);
  const load = useCallback(() => staffMarketApi.reports(done), [done]);
  const queue = useQueue(load);
  return (
    <>
      <Filters
        label="Signalements affichés"
        value={done ? "done" : "open"}
        onChange={(k) => setDone(k === "done")}
        options={[
          {
            key: "open",
            label: "À traiter",
            count: done ? undefined : queue.items?.length,
          },
          { key: "done", label: "Classés" },
        ]}
      />
      <Problem text={queue.error} />
      <Desk
        key={String(done)}
        label="Signalements"
        items={queue.items}
        line={(r) => ({
          id: r.id,
          title: r.product?.name ?? "La boutique",
          detail: `${r.shop.name} · ${countryName(r.shop.country)}`,
          badge: r.resolvedAt ? (
            <span className="pill neutral">{nearDay(r.resolvedAt)}</span>
          ) : r.answeredAt ? (
            <span className="pill paid">Réponse</span>
          ) : r.askedAt ? (
            <span className="pill">Question posée</span>
          ) : (
            <Waiting at={r.createdAt} />
          ),
        })}
        empty={
          done
            ? { icon: "shop", title: "Aucun signalement classé" }
            : {
                icon: "shop",
                title: "Aucun signalement à traiter",
                text: "Quand un acheteur signale un produit ou une boutique, il arrive ici.",
              }
        }
      >
        {(r) => (
          <ReportFile
            report={r}
            busy={queue.busy}
            canDecide={canDecide}
            act={queue.act}
          />
        )}
      </Desk>
    </>
  );
}

const QUESTIONS = [
  "Peux-tu envoyer une vraie photo du produit ?",
  "La commande a-t-elle bien été livrée ?",
  "Que proposes-tu à l’acheteur ?",
];

function ReportFile({
  report: r,
  busy,
  canDecide,
  act,
}: {
  report: StaffMarketReport;
  busy: boolean;
  canDecide: boolean;
  act: (action: () => Promise<unknown>) => Promise<boolean>;
}) {
  const { ask, dialog } = useAsk();
  const { shop, product } = r;

  async function question() {
    const text = await ask({
      title: `Demander une réponse à ${shop.name}`,
      text: "Le vendeur est prévenu et répond depuis sa boutique. Le message de l’acheteur ne lui est pas montré.",
      action: "Envoyer",
      reason: { label: "Ta question", ideas: QUESTIONS },
    });
    if (text) void act(() => staffMarketApi.askShop(r.id, text));
  }
  async function drop() {
    const go = await ask({
      title: "Classer sans suite ?",
      text: "Le produit et la boutique restent en ligne.",
      action: "Classer",
    });
    if (go !== null) void act(() => staffMarketApi.resolve(r.id));
  }
  async function hide() {
    const reason = await ask({
      title: `Retirer « ${product!.name} » ?`,
      text: "Le produit disparaît du Marché. Le signalement est classé.",
      action: "Retirer le produit",
      danger: true,
      reason: {
        label: "Raison, lue par le vendeur",
        ideas: ["Photo trompeuse", "Produit interdit", "Produit contrefait"],
      },
    });
    if (reason) {
      void act(async () => {
        await staffMarketApi.hide(product!.id, reason);
        await staffMarketApi.resolve(r.id);
      });
    }
  }

  return (
    <section className="panel file">
      {dialog}
      <div className={`report-file${product ? "" : " no-photo"}`}>
        {product &&
          (product.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={product.imageUrl} alt={product.name} />
          ) : (
            <span className="no-picture">
              <Icon name="photo" size={32} />
              Aucune photo
            </span>
          ))}
        <div className="col">
          <div>
            <h2>
              {product ? (
                product.hiddenAt ? (
                  product.name
                ) : (
                  <Link href={`/marche/p/${product.id}`}>{product.name}</Link>
                )
              ) : (
                <Link href={`/b/${shop.slug}`}>{shop.name}</Link>
              )}
            </h2>
            {product && (
              <p className="muted">
                {[
                  formatFcfa(product.price),
                  product.stock !== null && `${count(product.stock)} en stock`,
                  plural(product.orders, "commande"),
                  product.hiddenAt && "déjà retiré",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
          </div>
          <p className="note refused">
            <b>Signalement :</b> « {r.reason} »
          </p>
          {r.question && (
            <p className="note">
              <b>Question du {r.askedAt && dayTime(r.askedAt)} :</b> {r.question}
            </p>
          )}
          {r.answer ? (
            <p className="note paid">
              <b>Réponse du vendeur :</b> {r.answer}
            </p>
          ) : (
            r.question && !r.resolvedAt && (
              <p className="muted">Le vendeur n’a pas encore répondu.</p>
            )
          )}
          <Facts
            lines={[
              [
                "Boutique",
                <Link key="b" href={`/b/${shop.slug}`}>
                  {shop.name}
                  {shop.verified ? ", vérifiée" : ""}
                </Link>,
              ],
              ["Ouverte", nearDay(shop.createdAt)],
              ["Produits en ligne", count(shop.products)],
              ["Commandes en 30 jours", count(shop.ordersMonth)],
              [
                "Signalements",
                shop.reports <= 1 ? "1, le premier" : count(shop.reports),
              ],
              ["Reçu le", dayTime(r.createdAt)],
              ["Classé le", r.resolvedAt && dayTime(r.resolvedAt)],
            ]}
          />
        </div>
      </div>
      {!r.resolvedAt &&
        (canDecide ? (
          <>
            <hr />
            <div className="file-actions">
              <button
                type="button"
                className={`small${r.answer ? " secondary" : ""}`}
                disabled={busy}
                onClick={question}
              >
                {r.question
                  ? "Poser une autre question"
                  : "Demander une réponse au vendeur"}
              </button>
              <button
                type="button"
                className="small secondary"
                disabled={busy}
                onClick={drop}
              >
                Classer sans suite
              </button>
              {product && !product.hiddenAt && (
                <button
                  type="button"
                  className="link danger-link"
                  disabled={busy}
                  onClick={hide}
                >
                  Retirer le produit
                </button>
              )}
            </div>
          </>
        ) : (
          <p className="muted">Lecture seule pour ton rôle.</p>
        ))}
    </section>
  );
}

function SearchLine({
  placeholder,
  onSearch,
}: {
  placeholder: string;
  onSearch: (q: string) => void;
}) {
  const [q, setQ] = useState("");
  return (
    <form
      className="search-box slim"
      role="search"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSearch(q.trim());
      }}
    >
      <Icon name="search" size={18} />
      <input
        type="search"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          if (!e.target.value) onSearch("");
        }}
        placeholder={placeholder}
        aria-label={placeholder}
      />
    </form>
  );
}

function Shops({ canDecide }: { canDecide: boolean }) {
  const [status, setStatus] = useState<"all" | "active" | "suspended">("all");
  const [q, setQ] = useState("");
  const load = useCallback(
    () =>
      staffMarketApi.shops(status === "all" ? undefined : status, q || undefined),
    [status, q],
  );
  const queue = useQueue(load);
  const { ask, dialog } = useAsk();
  return (
    <>
      {dialog}
      <div className="bar-row">
        <Filters
          label="Boutiques affichées"
          value={status}
          onChange={setStatus}
          options={[
            { key: "all", label: "Toutes" },
            { key: "active", label: "Ouvertes" },
            { key: "suspended", label: "Suspendues" },
          ]}
        />
        <SearchLine placeholder="Nom ou lien de la boutique" onSearch={setQ} />
      </div>
      <Table
        queue={queue}
        empty="Aucune boutique ici"
        head={["Boutique", "Contact", "Produits", "Commandes", "Signalements", "État", ""]}
      >
        {(s) => (
          <tr key={s.id}>
            <td>
              <Named
                name={<Link href={`/b/${s.slug}`}>{s.name}</Link>}
                detail={[
                  s.city,
                  countryName(s.country),
                  s.verified && "vérifiée",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              />
            </td>
            <td data-label="Contact">
              <Link href={`/staff/createurs/${s.ownerId}`}>{s.whatsapp}</Link>
            </td>
            <td data-label="Produits">{count(s.products)}</td>
            <td data-label="Commandes">{count(s.orders)}</td>
            <td data-label="Signalements">
              {s.openReports ? (
                <span className="pill refused">{s.openReports}</span>
              ) : (
                "0"
              )}
            </td>
            <td data-label="État">
              <span>
                <span className={`pill ${s.suspendedAt ? "refused" : "paid"}`}>
                  {s.suspendedAt ? "Suspendue" : "Ouverte"}
                </span>
                {s.suspendReason && (
                  <small className="muted under">{s.suspendReason}</small>
                )}
              </span>
            </td>
            <td className="end">
              {canDecide && (
                <button
                  type="button"
                  className="small secondary"
                  disabled={queue.busy}
                  onClick={async () => {
                    const reason = await ask(
                      s.suspendedAt
                        ? {
                            title: `Rouvrir ${s.name} ?`,
                            action: "Rouvrir",
                            reason: { label: "Raison, gardée au journal" },
                          }
                        : {
                            title: `Suspendre ${s.name} ?`,
                            text: "La boutique et ses produits disparaissent du Marché.",
                            action: "Suspendre",
                            danger: true,
                            reason: { label: "Raison, lue par le vendeur" },
                          },
                    );
                    if (reason) {
                      void queue.act(() =>
                        s.suspendedAt
                          ? staffMarketApi.restore(s.id, reason)
                          : staffMarketApi.suspend(s.id, reason),
                      );
                    }
                  }}
                >
                  {s.suspendedAt ? "Rouvrir" : "Suspendre"}
                </button>
              )}
            </td>
          </tr>
        )}
      </Table>
    </>
  );
}

function Products({ canDecide }: { canDecide: boolean }) {
  const [status, setStatus] = useState<"visible" | "hidden" | "reported">("visible");
  const [q, setQ] = useState("");
  const load = useCallback(
    () => staffMarketApi.products(status, q || undefined),
    [status, q],
  );
  const queue = useQueue(load);
  const { ask, dialog } = useAsk();
  return (
    <>
      {dialog}
      <div className="bar-row">
        <Filters
          label="Produits affichés"
          value={status}
          onChange={setStatus}
          options={[
            { key: "visible", label: "En ligne" },
            { key: "reported", label: "Signalés" },
            { key: "hidden", label: "Retirés" },
          ]}
        />
        <SearchLine placeholder="Nom du produit" onSearch={setQ} />
      </div>
      <Table
        queue={queue}
        empty="Aucun produit ici"
        head={["Produit", "Boutique", "Prix", "Vues", "Commandes", "Signalements", ""]}
      >
        {(p) => (
          <tr key={p.id}>
            <td>
              <span className="who">
                <span className="thumb small" aria-hidden="true">
                  {p.images[0] ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.images[0]} alt="" loading="lazy" />
                  ) : (
                    <Icon name="photo" size={18} />
                  )}
                </span>
                <Named
                  name={
                    p.hiddenAt ? (
                      p.name
                    ) : (
                      <Link href={`/marche/p/${p.id}`}>{p.name}</Link>
                    )
                  }
                  detail={p.hiddenReason && `Retiré : ${p.hiddenReason}`}
                />
              </span>
            </td>
            <td data-label="Boutique">
              <Link href={`/b/${p.shop.slug}`}>{p.shop.name}</Link>
            </td>
            <td data-label="Prix">{formatFcfa(p.price)}</td>
            <td data-label="Vues">{count(p.views)}</td>
            <td data-label="Commandes">{count(p.orders)}</td>
            <td data-label="Signalements">
              {p.openReports ? (
                <span className="pill refused">{p.openReports}</span>
              ) : (
                "0"
              )}
            </td>
            <td className="end">
              {canDecide && (
                <button
                  type="button"
                  className="small secondary"
                  disabled={queue.busy}
                  onClick={async () => {
                    const reason = await ask(
                      p.hiddenAt
                        ? {
                            title: `Remettre « ${p.name} » en ligne ?`,
                            action: "Remettre en ligne",
                            reason: { label: "Raison, gardée au journal" },
                          }
                        : {
                            title: `Retirer « ${p.name} » ?`,
                            action: "Retirer",
                            danger: true,
                            reason: { label: "Raison, lue par le vendeur" },
                          },
                    );
                    if (reason) {
                      void queue.act(() =>
                        p.hiddenAt
                          ? staffMarketApi.show(p.id, reason)
                          : staffMarketApi.hide(p.id, reason),
                      );
                    }
                  }}
                >
                  {p.hiddenAt ? "Remettre" : "Retirer"}
                </button>
              )}
            </td>
          </tr>
        )}
      </Table>
    </>
  );
}

/** The lives the Marché shows: now, and in the next seven days. */
function Lives({ canDecide }: { canDecide: boolean }) {
  const queue = useQueue(staffMarketApi.lives);
  const { ask, dialog } = useAsk();
  return (
    <>
      {dialog}
      <p className="muted">
        Les lives des boutiques en direct et des sept prochains jours, comme le
        Marché les montre.
      </p>
      <Table
        queue={queue}
        empty="Aucun live au programme"
        head={["Live", "Boutique", "Quand", "Compte TikTok", "État", ""]}
      >
        {(l) => (
          <tr key={l.id}>
            <td>
              <Named
                name={l.title}
                detail={l.hiddenReason && `Retiré : ${l.hiddenReason}`}
              />
            </td>
            <td data-label="Boutique">
              {l.shop ? <Link href={`/b/${l.shop.slug}`}>{l.shop.name}</Link> : "–"}
            </td>
            <td data-label="Quand">{l.at ? dayTime(l.at) : "heure à choisir"}</td>
            <td data-label="Compte TikTok">
              <a href={l.tiktokUrl} target="_blank" rel="noreferrer">
                @{l.tiktokUsername}
              </a>
            </td>
            <td data-label="État">
              <span
                className={`pill ${l.hiddenAt ? "refused" : l.status === "RUNNING" ? "paid" : "pending"}`}
              >
                {l.hiddenAt ? "Retiré" : l.status === "RUNNING" ? "En direct" : "Prévu"}
              </span>
            </td>
            <td className="end">
              {canDecide && (
                <button
                  type="button"
                  className="small secondary"
                  disabled={queue.busy}
                  onClick={async () => {
                    const reason = await ask(
                      l.hiddenAt
                        ? {
                            title: "Remettre ce live au programme ?",
                            action: "Remettre",
                            reason: { label: "Raison, gardée au journal" },
                          }
                        : {
                            title: "Retirer ce live du programme ?",
                            text: "Il disparaît du Marché. Le live lui-même n’est pas arrêté.",
                            action: "Retirer",
                            danger: true,
                            reason: { label: "Raison, lue par la boutique" },
                          },
                    );
                    if (reason) {
                      void queue.act(() =>
                        l.hiddenAt
                          ? staffMarketApi.showLive(l.liveId, reason)
                          : staffMarketApi.hideLive(l.liveId, reason),
                      );
                    }
                  }}
                >
                  {l.hiddenAt ? "Remettre" : "Retirer"}
                </button>
              )}
            </td>
          </tr>
        )}
      </Table>
    </>
  );
}

/** Zedeka's deliveries, and the cash it still owes Viewzo. */
function Deliveries({ canMark }: { canMark: boolean }) {
  const [filter, setFilter] = useState<"open" | "due" | "all">("open");
  const [due, setDue] = useState<{ count: number; amount: number } | null>(null);
  const load = useCallback(
    () =>
      staffMarketApi.deliveries(filter).then((r) => {
        setDue(r.due);
        return r.deliveries;
      }),
    [filter],
  );
  const queue = useQueue<StaffDelivery>(load);
  return (
    <>
      <p className={due?.count ? "note pending" : "muted"}>
        {!!due?.count && (
          <b>
            Zedeka doit {formatFcfa(due.amount)} (
            {plural(due.count, "livraison")}).{" "}
          </b>
        )}
        Zedeka encaisse le produit et la livraison en espèces, puis reverse à
        Viewzo. Le prix du produit est déjà sur le solde de la boutique.
      </p>
      <Filters
        label="Livraisons affichées"
        value={filter}
        onChange={setFilter}
        options={[
          { key: "open", label: "En cours" },
          { key: "due", label: "À recevoir de Zedeka", count: due?.count },
          { key: "all", label: "Toutes" },
        ]}
      />
      <Table
        queue={queue}
        empty="Aucune livraison ici"
        head={["Commande", "Boutique", "Encaissé", "Date", "État", ""]}
      >
        {(d) => (
          <tr key={d.id}>
            <td>
              <Named
                name={`${d.order.quantity} × ${d.order.name}`}
                detail={`${d.order.code} · Zedeka ${d.code ?? d.ref}`}
              />
            </td>
            <td data-label="Boutique">
              <Link href={`/b/${d.shop.slug}`}>{d.shop.name}</Link>
            </td>
            <td data-label="Encaissé">
              <Named
                name={formatFcfa(d.cashToCollect)}
                detail={`dont ${formatFcfa(d.fee)} de livraison`}
              />
            </td>
            <td data-label="Date">{dayTime(d.createdAt)}</td>
            <td data-label="État">
              <span>
                <DeliveryLine d={d} forShop />
                {(d.reason || d.remittedAt) && (
                  <small className="muted under">
                    {[d.reason, d.remittedAt && `reversé le ${dayTime(d.remittedAt)}`]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                )}
              </span>
            </td>
            <td className="end">
              {canMark && d.status === "DELIVERED" && (
                <button
                  type="button"
                  className="small secondary"
                  disabled={queue.busy}
                  onClick={() =>
                    void queue.act(() => staffMarketApi.remitted(d.id, !d.remittedAt))
                  }
                >
                  {d.remittedAt ? "Pas encore reversé" : "Argent reçu"}
                </button>
              )}
            </td>
          </tr>
        )}
      </Table>
    </>
  );
}

const slug = (name: string) =>
  name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);

function Categories({ canEdit }: { canEdit: boolean }) {
  const queue = useQueue(staffMarketApi.categories);
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState("");
  const id = slug(name);

  function add(e: FormEvent) {
    e.preventDefault();
    const position = (queue.items?.length ?? 0) + 1;
    void queue.act(async () => {
      await staffMarketApi.createCategory({
        id,
        name,
        emoji: emoji || undefined,
        position,
      });
      setName("");
      setEmoji("");
    });
  }

  return (
    <>
      <Table
        queue={queue}
        empty="Aucune catégorie"
        head={["Catégorie", "Produits", "Ordre", "Visible"]}
      >
        {(c) => (
          <tr key={c.id}>
            <td>
              <strong>
                {c.emoji} {c.name}
              </strong>
            </td>
            <td data-label="Produits">{count(c._count.products)}</td>
            <td data-label="Ordre">{c.position}</td>
            <td data-label="Visible">
              {canEdit ? (
                <Switch
                  label={`${c.name} visible`}
                  checked={c.active}
                  disabled={queue.busy}
                  onChange={(active) =>
                    void queue.act(() =>
                      staffMarketApi.updateCategory(c.id, { active }),
                    )
                  }
                />
              ) : c.active ? (
                "oui"
              ) : (
                "non"
              )}
            </td>
          </tr>
        )}
      </Table>
      {canEdit && (
        <section className="panel">
          <h2>Ajouter une catégorie</h2>
          <form className="add-line" onSubmit={add}>
            <label className="tiny">
              Emoji
              <input
                value={emoji}
                onChange={(e) => setEmoji(e.target.value)}
                placeholder="📚"
                maxLength={8}
              />
            </label>
            <label>
              Nom
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                minLength={2}
                maxLength={40}
                required
              />
            </label>
            <button className="secondary" disabled={queue.busy || id.length < 2}>
              Ajouter
            </button>
          </form>
        </section>
      )}
    </>
  );
}
