"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ReactNode } from "react";
import { Empty } from "../../_ui/parts";
import { PageHead } from "../../_ui/page-head";
import "../brand-publish.css";

const PAGES = [
  { href: "contenus", label: "Contenus" },
  { href: "calendrier", label: "Calendrier" },
  { href: "comptes", label: "Comptes" },
] as const;

/** The three pages of the publishing of one order, under the order's title. */
export function BrandNav({ orderId, title, hint, children }: { orderId: string; title: string; hint?: ReactNode; children?: ReactNode }) {
  const pathname = usePathname();
  return (
    <>
      <PageHead title={title} hint={hint}>
        <Link className="button secondary small" href={`/comptes-marque/${orderId}`}>
          La commande
        </Link>
        {children}
      </PageHead>
      <nav className="page-tabs" aria-label="Publication">
        {PAGES.map((p) => {
          const href = `/comptes-marque/${orderId}/${p.href}`;
          return (
            <Link key={p.href} href={href} role="tab" aria-selected={pathname === href}>
              {p.label}
            </Link>
          );
        })}
      </nav>
    </>
  );
}

/** The module is switched off, or the order is not this brand's. */
export function Unavailable({ message }: { message: string }) {
  return (
    <div className="page">
      <section className="panel">
        <Empty icon="at" title={message}>
          <Link className="button secondary" href="/comptes-marque">
            Mes commandes
          </Link>
        </Empty>
      </section>
    </div>
  );
}

export const OFF = "Les comptes marque ne sont pas encore ouverts.";
