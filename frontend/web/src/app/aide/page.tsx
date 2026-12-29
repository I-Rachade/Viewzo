"use client";

import { useEffect, useState } from "react";
import { QUESTIONS, searchQuestions } from "@/lib/help";
import { SupportCard } from "../_auth/support-card";
import { Icon } from "../_shell/icons";
import { PublicHead } from "../_shell/public-head";
import { useSession } from "../_shell/session";
import { PageHead } from "../_ui/page-head";
import { Empty } from "../_ui/parts";
import { Questions } from "../_ui/questions";
import { supportLink } from "@/lib/legal";

// The simple answers, before writing to the team.
export default function HelpPage() {
  const { user, mode } = useSession();
  const [typed, setTyped] = useState("");
  const [open, setOpen] = useState<string>();

  // "/aide#capture": a link to one answer.
  useEffect(() => {
    const read = () => {
      const id = window.location.hash.slice(1);
      setOpen(id || undefined);
      if (id) document.getElementById(id)?.scrollIntoView({ block: "center" });
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  // Their own side first.
  const all = user
    ? [...QUESTIONS].sort(
        (a, b) => Number(b.for === mode) - Number(a.for === mode),
      )
    : QUESTIONS;
  const found = searchQuestions(typed, all);
  const contact = !!supportLink("");

  return (
    <>
      <PublicHead />
      <div className={user ? "page" : "page public-page"}>
        <PageHead title="Aide" />
        <label className="search-box">
          <Icon name="search" />
          <input
            type="search"
            aria-label="Chercher une réponse"
            placeholder="Paiement, capture, refus…"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
        <div className={contact ? "split" : undefined}>
          <section className="panel" aria-live="polite">
            {found.length ? (
              <Questions
                key={typed.trim() || open}
                items={found}
                open={typed.trim() ? found[0].id : (open ?? found[0].id)}
              />
            ) : (
              <Empty icon="search" title="Aucune réponse trouvée">
                <p>
                  Essaie avec un mot plus simple, comme « retrait », « capture »
                  ou « campagne ».
                </p>
              </Empty>
            )}
          </section>
          <SupportCard
            title="Écrire à l’équipe"
            text="Sur WhatsApp. Ton message part avec ton numéro de dossier."
            message={
              user
                ? `Bonjour, dossier ${user.country}-${user.priorityRank}. `
                : "Bonjour, "
            }
          />
        </div>
      </div>
    </>
  );
}
