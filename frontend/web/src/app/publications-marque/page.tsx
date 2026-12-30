"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { NETWORK_LABELS } from "@/lib/api";
import { brandPostsApi, CreatorPost, isModuleOff, POST_LABELS, POST_TONE, windowLabel } from "@/lib/brand-publish";
import { dayTime, nearDayTime, plural } from "@/lib/format";
import { useRequireUser } from "../_shell/session";
import { PageHead } from "../_ui/page-head";
import { Empty } from "../_ui/parts";
import { LoadingCard } from "../loading-card";
import "../comptes-marque/brand-publish.css";

// The creator's brand posts: to publish now, late, coming next, and those
// still open for replies to comments (48 h).
export default function BrandPostsPage() {
  const user = useRequireUser();
  const [posts, setPosts] = useState<CreatorPost[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    brandPostsApi.list().then(setPosts, (e) =>
      setError(isModuleOff(e) ? "Les comptes marque ne sont pas encore ouverts." : (e as Error).message),
    );
  }, [user]);

  if (error) {
    return (
      <div className="page">
        <PageHead title="Comptes marque" />
        <section className="panel">
          <Empty icon="at" title={error} />
        </section>
      </div>
    );
  }
  if (!posts) return <LoadingCard />;

  const now = posts.filter((p) => p.status === "RELEASED");
  const late = posts.filter((p) => p.status === "LATE");
  const next = posts.filter((p) => p.status === "QUEUED");
  const replies = posts.filter((p) => p.status === "PUBLISHED" || p.status === "VERIFIED");

  return (
    <div className="page">
      <PageHead
        title="Publications du jour"
        hint={now.length + late.length ? `${plural(now.length + late.length, "publication")} à faire` : "Rien à publier pour l’instant"}
      />
      {posts.length === 0 && (
        <section className="panel">
          <Empty icon="at" title="Aucune publication prévue">
            <p>Quand une marque planifie une vidéo sur un de tes comptes marque, elle arrive ici au début de sa fenêtre.</p>
          </Empty>
        </section>
      )}
      <Group title="En retard" posts={late} />
      <Group title="À publier maintenant" posts={now} />
      <Group title="Bientôt" posts={next} />
      <Group title="Répondre aux commentaires" posts={replies} />
    </div>
  );
}

function Group({ title, posts }: { title: string; posts: CreatorPost[] }) {
  if (!posts.length) return null;
  return (
    <section className="panel">
      <h2 className="panel-head">{title}</h2>
      <ul className="list">
        {posts.map((p) => (
          <li key={p.id} className="list-row">
            <div className="list-text">
              <strong>
                @{p.account.handle ?? "compte"} · {NETWORK_LABELS[p.account.network]}
              </strong>
              <span>
                {p.account.brand} · {p.content?.title}
                {p.status === "QUEUED" && ` · ${p.windowStart ? nearDayTime(p.windowStart) : ""}`}
                {(p.status === "RELEASED" || p.status === "LATE") && ` · fenêtre ${windowLabel(p.windowStart, p.windowEnd)}`}
                {p.status === "LATE" && p.reassignAt && ` · à publier avant ${dayTime(p.reassignAt)}`}
                {p.repliesUntil && (p.status === "PUBLISHED" || p.status === "VERIFIED") && ` · jusqu’à ${dayTime(p.repliesUntil)}`}
              </span>
            </div>
            <span className={`pill ${POST_TONE[p.status]}`}>{POST_LABELS[p.status]}</span>
            {p.status !== "QUEUED" && (
              <Link className={`button small${p.status === "LATE" ? " coral" : ""}`} href={`/publications-marque/${p.id}`}>
                {p.status === "PUBLISHED" || p.status === "VERIFIED" ? "Répondre" : "Publier"}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
