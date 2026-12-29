"use client";

import Link from "next/link";
import { FormEvent, useEffect, useState } from "react";
import { ShopQuestion, shopQuestionsApi } from "@/lib/api";
import { nearDayTime } from "@/lib/format";
import { useRequireUser } from "../../_shell/session";
import { PageHead } from "../../_ui/page-head";
import { Empty } from "../../_ui/parts";
import { LoadingCard } from "../../loading-card";
import { Toast } from "../../toast";

/** What the Viewzo team asks a shop after a report. */
export default function ShopQuestionsPage() {
  const user = useRequireUser();
  const [items, setItems] = useState<ShopQuestion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (user) {
      shopQuestionsApi.list().then(setItems, (e) => setError((e as Error).message));
    }
  }, [user]);

  if (!items) {
    return error ? (
      <p className="note refused" role="alert">
        {error}
      </p>
    ) : (
      <LoadingCard />
    );
  }
  return (
    <div className="page">
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
      <PageHead
        title="Questions de l’équipe"
        hint="Réponds vite et simplement : l’équipe décide avec ta réponse."
      >
        <Link className="button small secondary" href="/boutique">
          Ma boutique
        </Link>
      </PageHead>
      {items.length ? (
        items.map((q) => (
          <Question
            key={q.id}
            question={q}
            onAnswered={(list) => {
              setItems(list);
              setToast("Réponse envoyée");
            }}
          />
        ))
      ) : (
        <section className="panel">
          <Empty icon="chat" title="Aucune question">
            <p>Si l’équipe a besoin d’une précision, elle t’écrit ici.</p>
          </Empty>
        </section>
      )}
    </div>
  );
}

function Question({
  question: q,
  onAnswered,
}: {
  question: ShopQuestion;
  onAnswered: (list: ShopQuestion[]) => void;
}) {
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onAnswered(await shopQuestionsApi.answer(q.id, answer.trim()));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>
          {q.product ? (
            <Link href={`/marche/p/${q.product.id}`}>{q.product.name}</Link>
          ) : (
            "Ta boutique"
          )}
        </h2>
        <span
          className={`pill ${q.answer ? "paid" : q.resolvedAt ? "neutral" : "pending"}`}
        >
          {q.answer ? "Répondu" : q.resolvedAt ? "Classé" : "À répondre"}
        </span>
      </div>
      <p>{q.question}</p>
      <small className="muted">{nearDayTime(q.askedAt)}</small>
      {q.answer ? (
        <p className="note">
          <b>Ta réponse :</b> {q.answer}
        </p>
      ) : (
        !q.resolvedAt && (
          <form className="stack" onSubmit={send}>
            <label>
              Ta réponse
              <textarea
                rows={3}
                maxLength={1000}
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
                required
              />
            </label>
            {error && (
              <p className="note refused" role="alert">
                {error}
              </p>
            )}
            <button disabled={busy || answer.trim().length < 2}>Répondre</button>
          </form>
        )
      )}
    </section>
  );
}
