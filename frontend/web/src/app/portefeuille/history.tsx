"use client";

import Link from "next/link";
import { useState } from "react";
import { WalletTransaction } from "@/lib/api";
import { formatFcfa } from "@/lib/format";
import { exportLines, lineDetail, lineTitle } from "@/lib/wallet";
import { Filters } from "../_ui/filters";
import { Empty, Row } from "../_ui/parts";

type Filter = "ALL" | "IN" | "OUT";

/** Each line says what the money was for. */
export function History({
  lines,
  names,
  empty,
}: {
  lines: WalletTransaction[];
  // What money in and money out are called here.
  names: { in: string; out: string };
  empty: string;
}) {
  const [filter, setFilter] = useState<Filter>("ALL");
  const shown = lines.filter(
    (t) => filter === "ALL" || t.amount > 0 === (filter === "IN"),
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
            options={[
              { key: "ALL", label: "Tout" },
              { key: "IN", label: names.in },
              { key: "OUT", label: names.out },
            ]}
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
                    {t.type === "WITHDRAWAL" && t.payment?.status === "SUCCEEDED" && (
                      <>
                        {" · "}
                        <Link href={`/portefeuille/recu?ref=${t.payment.reference}`}>
                          voir le reçu
                        </Link>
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
