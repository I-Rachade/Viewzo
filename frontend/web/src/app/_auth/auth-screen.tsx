import Link from "next/link";
import { ReactNode } from "react";
import { Icon } from "../_shell/icons";
import { Logo } from "../logo";

const PROMISES = [
  "Payé à partir de 500 vues vérifiées",
  "Argent reçu par Mobile Money",
  "Un seul compte TikTok ou WhatsApp suffit",
];

/**
 * The frame of every way in: what Viewzo says on the left, the form on the
 * right. [text] stands in for the three promises.
 */
export function AuthScreen({
  title,
  hint,
  promise,
  text,
  step,
  onBack,
  children,
}: {
  title: string;
  hint?: ReactNode;
  promise: string;
  text?: string;
  // "Étape 1 sur 3", with its bar.
  step?: { now: number; of: number };
  onBack?: () => void;
  children: ReactNode;
}) {
  return (
    <div className="auth">
      <aside className="auth-side">
        <Link href="/" className="brand">
          <Logo size={34} />
          Viewzo
        </Link>
        <div className="auth-promise">
          <strong>{promise}</strong>
          {text ? (
            <p>{text}</p>
          ) : (
            <ul>
              {PROMISES.map((p) => (
                <li key={p}>
                  <Icon name="check" />
                  {p}
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
      <div className="auth-form">
        <div className="auth-sheet">
          <div className="auth-top">
            {onBack ? (
              <button
                type="button"
                className="icon-button"
                aria-label="Retour"
                onClick={onBack}
              >
                <Icon name="back" />
              </button>
            ) : (
              <Link href="/" className="auth-mark" aria-label="Accueil Viewzo">
                <Logo size={44} />
              </Link>
            )}
            {step && (
              <strong>
                Étape {step.now} sur {step.of}
              </strong>
            )}
          </div>
          {step && (
            <div className="progress" aria-hidden="true">
              <span style={{ width: `${(step.now / step.of) * 100}%` }} />
            </div>
          )}
          <h1>{title}</h1>
          {hint && <p>{hint}</p>}
          {children}
        </div>
      </div>
    </div>
  );
}
