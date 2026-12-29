"use client";

import { ReactNode, useState } from "react";
import { Icon } from "../_shell/icons";

/** Puts [text] on the clipboard and says so. */
export function CopyButton({
  text,
  children,
  className = "secondary small",
}: {
  text: string;
  children: ReactNode;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={className}
      onClick={() =>
        navigator.clipboard.writeText(text).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          },
          () => {},
        )
      }
    >
      <Icon name={copied ? "check" : "copy"} size={17} />
      <span aria-live="polite">{copied ? "Copié" : children}</span>
    </button>
  );
}

/** A code or a number in a box, with its copy button. */
export function CopyBox({ text }: { text: string }) {
  return (
    <div className="copy-box">
      <strong>{text}</strong>
      <CopyButton text={text} className="link">
        <span className="sr-only">Copier</span>
      </CopyButton>
    </div>
  );
}
