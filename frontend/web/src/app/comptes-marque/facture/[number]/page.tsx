"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { BrandInvoice, brandOrdersApi, formatFcfa } from "@/lib/api";
import { dayTime } from "@/lib/format";
import { countryName } from "../../../country-select";
import { LoadingCard } from "../../../loading-card";
import { Logo } from "../../../logo";
import { useRequireUser } from "../../../_shell/session";
import { PageHead } from "../../../_ui/page-head";
import { Empty } from "../../../_ui/parts";
import { isUnavailable, UNAVAILABLE } from "../../unavailable";

// An invoice made at each payment; printed or saved as PDF by the browser.
export default function InvoicePage() {
  const user = useRequireUser();
  const { number } = useParams<{ number: string }>();
  const [invoice, setInvoice] = useState<BrandInvoice | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    brandOrdersApi.invoice(number).then(setInvoice, (e) =>
      setError(isUnavailable(e) ? UNAVAILABLE : (e as Error).message),
    );
  }, [user, number]);

  if (error) {
    return (
      <div className="page">
        <PageHead title="Facture" />
        <section className="panel">
          <Empty icon="file" title={error} />
        </section>
      </div>
    );
  }
  if (!invoice) return <LoadingCard />;

  return (
    <div className="page">
      <PageHead title={`Facture ${invoice.number}`}>
        <button type="button" className="secondary small" onClick={() => window.print()}>
          Imprimer ou enregistrer en PDF
        </button>
        {invoice.orderId && (
          <Link className="button secondary small" href={`/comptes-marque/${invoice.orderId}`}>
            Retour à la commande
          </Link>
        )}
      </PageHead>
      <section className="panel receipt invoice">
        <header>
          <Logo />
          <div>
            <strong>Facture {invoice.number}</strong>
            <small>{dayTime(invoice.issuedAt)}</small>
          </div>
        </header>
        <dl className="check-list">
          <div>
            <dt>Client</dt>
            <dd>
              {[invoice.buyer.name, invoice.buyer.email, invoice.buyer.phone, countryName(invoice.buyer.country)]
                .filter(Boolean)
                .join(" · ")}
            </dd>
          </div>
          <div>
            <dt>Commande</dt>
            <dd>
              {invoice.orderCode} · Comptes marque{invoice.brandName ? ` ${invoice.brandName}` : ""}
            </dd>
          </div>
          <div>
            <dt>Paiement</dt>
            <dd>
              {invoice.method === "WALLET" ? "Solde du portefeuille" : "Mobile Money"}
              {invoice.paymentReference ? ` · ${invoice.paymentReference}` : ""}
            </dd>
          </div>
        </dl>
        <table>
          <thead>
            <tr>
              <th>Désignation</th>
              <th className="num">Montant</th>
            </tr>
          </thead>
          <tbody>
            {invoice.lines.filter((l) => !l.tax).map((l) => (
              <tr key={l.label}>
                <td>{l.label}</td>
                <td className="num">{formatFcfa(l.amount)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            {invoice.beforeTax ? (
              <tr>
                <th>Total hors taxes</th>
                <th className="num">{formatFcfa(invoice.amount)}</th>
              </tr>
            ) : (
              <>
                <tr>
                  <td>Total hors taxes</td>
                  <td className="num">{formatFcfa(invoice.subtotal)}</td>
                </tr>
                {invoice.lines
                  .filter((l) => l.tax)
                  .map((l) => (
                    <tr key={l.label}>
                      <td>{l.label}</td>
                      <td className="num">{formatFcfa(l.amount)}</td>
                    </tr>
                  ))}
                <tr>
                  <th>Total TTC payé</th>
                  <th className="num">{formatFcfa(invoice.amount)}</th>
                </tr>
              </>
            )}
          </tfoot>
        </table>
        <p className="hint">
          Le montant hors taxes est placé en garantie dans le portefeuille Viewzo. Il est versé aux créateurs pour les publications
          et les vues vérifiées ; ce qui n’est pas utilisé te revient après la fin de la commande, une fois les dernières vues comptées.
        </p>
      </section>
    </div>
  );
}
