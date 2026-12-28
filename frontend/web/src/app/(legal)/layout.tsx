import Link from "next/link";
import { ReactNode } from "react";
import { Logo } from "../logo";
import { LegalNav } from "./legal-nav";
import styles from "./legal.module.css";

// The public frame of the legal pages, the same signed in or not.
export default function LegalLayout({ children }: { children: ReactNode }) {
  return (
    <div className={styles.page}>
      <header className={styles.top}>
        <Link href="/" className={styles.brand}>
          <Logo size={30} />
          Viewzo
        </Link>
        <LegalNav />
      </header>
      {children}
    </div>
  );
}
