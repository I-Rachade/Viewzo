"use client";

import { ReactNode } from "react";
import { formatWait } from "./use-resend";

/**
 * The six digits, and when a new code can be asked for: every new code
 * cancels the one on its way.
 */
export function CodeField({
  value,
  onChange,
  waitMs,
  busy,
  onResend,
  other,
}: {
  value: string;
  onChange: (value: string) => void;
  waitMs: number;
  busy: boolean;
  onResend: () => void;
  // Another way to get it (by SMS), offered with the new code.
  other?: ReactNode;
}) {
  return (
    <>
      <div className="code-field">
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          aria-label="Code à 6 chiffres"
          pattern="\d{6}"
          maxLength={6}
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))}
          autoFocus
          required
        />
        {Array.from({ length: 6 }, (_, i) => (
          <span
            key={i}
            aria-hidden="true"
            className={i < value.length ? "filled" : i === value.length ? "next" : ""}
          >
            {value[i]}
          </span>
        ))}
      </div>
      {waitMs > 0 ? (
        <p className="hint" role="timer">
          Nouveau code possible dans <b>{formatWait(waitMs)}</b>
        </p>
      ) : (
        <div className="auth-links">
          <button type="button" className="link" disabled={busy} onClick={onResend}>
            Renvoyer un code
          </button>
          {other}
        </div>
      )}
    </>
  );
}
