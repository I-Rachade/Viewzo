"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ReactNode, Suspense, useCallback, useEffect, useState } from "react";
import { formatFcfa, PaymentView, walletApi } from "@/lib/api";
import { supportLink } from "@/lib/legal";
import { stop } from "@/lib/format";
import { Icon, IconName } from "../../_shell/icons";
import { useSession } from "../../_shell/session";
import { webLink } from "../../_shell/links";
import { Tone } from "../../_ui/parts";
import { LoadingCard } from "../../loading-card";

// Where the payment provider sends the person back after its checkout.
export default function PaymentReturnPage() {
  return (
    <Suspense fallback={<LoadingCard />}>
      <PaymentStatus />
    </Suspense>
  );
}

const EVERY_MS = 3000;
const TRIES = 40;

function PaymentStatus() {
  const reference = useSearchParams().get("reference");
  const { todo, refreshUnread } = useSession();
  const [payment, setPayment] = useState<PaymentView | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const check = useCallback(async () => {
    const p = await walletApi.payment(reference!);
    setPayment(p);
    if (p.status === "SUCCEEDED") {
      refreshUnread();
      setBalance((await walletApi.summary()).available);
    }
    return p.status !== "PROCESSING";
  }, [reference, refreshUnread]);

  useEffect(() => {
    if (!reference) return;
    let timer: ReturnType<typeof setTimeout>;
    let tries = 0;
    const again = () =>
      check().then(
        (over) => {
          // The provider can take a moment to confirm.
          if (!over && ++tries < TRIES) timer = setTimeout(again, EVERY_MS);
        },
        (e) => setError((e as Error).message),
      );
    void again();
    return () => clearTimeout(timer);
  }, [reference, check]);

  if (!reference || error) {
    return (
      <Answer
        icon="alert"
        tone="refused"
        title="Paiement introuvable"
        text={error ?? "La référence manque dans l’adresse de cette page."}
      >
        <Link className="button" href="/portefeuille">
          Voir mon portefeuille
        </Link>
      </Answer>
    );
  }
  if (!payment) return <LoadingCard />;

  const amount = formatFcfa(payment.amount);
  const campaign = payment.campaignId;
  const toPay = todo.find((t) => t.kind === "PAY_CAMPAIGN");
  if (payment.status === "SUCCEEDED") {
    return (
      <Answer
        icon="check"
        tone="paid"
        title={`${amount} reçus`}
        text={
          campaign
            ? "Ta campagne est payée. L’équipe la vérifie, puis les créateurs la voient."
            : `${balance === null ? "" : `Ton solde est de ${formatFcfa(balance)}. `}Le reçu est dans ton portefeuille.`
        }
      >
        {campaign ? (
          <Link className="button" href={`/campaigns/${campaign}`}>
            Voir ma campagne
          </Link>
        ) : toPay ? (
          <Link className="button" href={webLink(toPay.link) ?? "/campaigns"}>
            Payer ma campagne
          </Link>
        ) : (
          <Link className="button" href="/portefeuille">
            Voir mon portefeuille
          </Link>
        )}
        <Link
          className="button secondary"
          href={`/portefeuille/recu?ref=${payment.reference}`}
        >
          Voir le reçu
        </Link>
      </Answer>
    );
  }
  if (payment.status === "PROCESSING") {
    return (
      <Answer
        icon="phone"
        tone="pending"
        title="Confirme sur ton téléphone"
        text={`Entre ton code Mobile Money pour payer ${amount}. Cette page se met à jour toute seule.`}
      >
        <button
          disabled={checking}
          onClick={async () => {
            setChecking(true);
            await check().catch(() => {});
            // Long enough to see that something was asked.
            setTimeout(() => setChecking(false), 800);
          }}
        >
          {checking ? "On regarde…" : "J’ai confirmé"}
        </button>
        {payment.checkoutUrl && (
          <a className="button secondary" href={payment.checkoutUrl}>
            Revenir à la page de paiement
          </a>
        )}
        <Link href={campaign ? "/campaigns" : "/portefeuille"}>
          Continuer plus tard
        </Link>
      </Answer>
    );
  }
  const contact = supportLink(
    `Bonjour, mon paiement ${payment.reference} n’est pas passé.`,
  );
  return (
    <Answer
      icon="close"
      tone="refused"
      title="Paiement non reçu"
      text={`${payment.failureReason ? stop(payment.failureReason) : "Ton solde Mobile Money est peut-être insuffisant."} Rien n’a été débité sur Viewzo.`}
    >
      <Link
        className="button"
        href={
          campaign
            ? `/campaigns/new?id=${campaign}&etape=5`
            : `/portefeuille?recharger=${payment.amount}`
        }
      >
        Réessayer
      </Link>
      {contact && (
        <a
          className="button secondary"
          href={contact}
          target="_blank"
          rel="noreferrer"
        >
          Écrire à l’équipe
        </a>
      )}
      <p className="hint">Référence {payment.reference}</p>
    </Answer>
  );
}

/** One color, one sentence, one button. */
function Answer({
  icon,
  tone,
  title,
  text,
  children,
}: {
  icon: IconName;
  tone: Tone;
  title: string;
  text: string;
  children: ReactNode;
}) {
  return (
    <section className="panel answer" role="status">
      <span className={`ic ${tone}`}>
        <Icon name={icon} size={30} />
      </span>
      <h1>{title}</h1>
      <p>{text}</p>
      {children}
    </section>
  );
}
