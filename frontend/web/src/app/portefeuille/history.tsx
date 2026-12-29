"use client";

import Link from "next/link";
import { useState } from "react";
import { WalletTransaction } from "@/lib/api";
import { formatFcfa } from "@/lib/format";
import { exportLines, lineDetail, lineTitle, receiptLink } from "@/lib/wallet";
import { Filters } from "../_ui/filters";
import { Empty, Row } from "../_ui/parts";

/** Each line says what the money was for. */
export function History({
  lines,
  filters,
  empty,
}: {
  lines: WalletTransaction[];
  // Beside "Tout".
  filters: { label: string; keep: (t: WalletTransaction) => boolean }[];
  empty: string;
}) {
  const [filter, setFilter] = useState("Tout");
  const shown = lines.filter(
    filters.find((f) => f.label === filter)?.keep ?? (() => true),
  );
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Historique</h2>
        {lines.length > 0 && (
          <button className="link" onClick={() => exportLines(shown)}>
            Exporter
          </button>
        )}
      </div>
      {lines.length === 0 ? (
        <Empty icon="wallet" title="Aucune opération pour l’instant">
          <p>{empty}</p>
        </Empty>
      ) : (
        <>
          <Filters
            label="Opérations"
            value={filter}
            onChange={setFilter}
            options={["Tout", ...filters.map((f) => f.label)].map((label) => ({
              key: label,
              label,
            }))}
          />
          <ul className="list">
            {shown.map((t) => (
              <Row
                key={t.id}
                icon={t.type === "WITHDRAWAL" || t.type === "DEPOSIT" ? "card" : t.amount > 0 ? "trend" : "megaphone"}
                tone={t.amount > 0 && t.status !== "CANCELLED" ? "paid" : "accent"}
                title={lineTitle(t)}
                detail={
                  <>
                    {lineDetail(t)}
                    {receiptLink(t) && (
                      <>
                        {" · "}
                        <Link href={receiptLink(t)!}>voir le reçu</Link>
                      </>
                    )}
                  </>
                }
              >
                <strong
                  className={
                    t.status === "CANCELLED" ? "amount void" : t.amount > 0 ? "amount money" : "amount"
                  }
                >
                  {t.amount > 0 ? "+" : ""}
                  {formatFcfa(t.amount)}
                </strong>
              </Row>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
