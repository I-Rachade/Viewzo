import { useId } from "react";

/**
 * The "Vues vérifiées" seal: a violet disc, the segmented status ring of the
 * logo and the V, with the words around it. Violet on every background; the
 * paid green stays for money. Same drawing as the receipt image and the app.
 */
export function VerifiedSeal({
  size = 56,
  label = "Vues vérifiées par Viewzo",
}: {
  size?: number;
  // Read by screen readers; empty when the words beside it already say it.
  label?: string;
}) {
  const arc = useId();
  return (
    <svg
      className="verified-seal"
      width={size}
      height={size}
      viewBox="0 0 120 120"
      role={label ? "img" : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
    >
      <defs>
        <path id={arc} d="M60 60 m-44 0 a44 44 0 1 1 88 0 a44 44 0 1 1 -88 0" />
      </defs>
      <circle cx="60" cy="60" r="58" fill="#5B3DF5" />
      <circle
        cx="60"
        cy="60"
        r="34"
        fill="none"
        stroke="#fff"
        strokeWidth="3.5"
        strokeDasharray="17.8 3.6"
        strokeLinecap="round"
        transform="rotate(-80 60 60)"
      />
      <path
        d="M47 53 60 73 73 53"
        fill="none"
        stroke="#fff"
        strokeWidth="8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Too small to read under 40 px: the ring and the V say it alone. */}
      {size >= 40 && (
        <text
          style={{ fontFamily: "var(--display)" }}
          fontWeight="700"
          fontSize="10.4"
          fill="#fff"
        >
          <textPath href={`#${arc}`} textLength="270" lengthAdjust="spacing">
            VUES VÉRIFIÉES · VIEWZO · CODE VZ ·{" "}
          </textPath>
        </text>
      )}
    </svg>
  );
}

/** The small pill beside a number of views: seal and words. */
export function VerifiedTag({ text = "Vues vérifiées" }: { text?: string }) {
  return (
    <span className="verified-tag">
      <VerifiedSeal size={18} label="" />
      {text}
    </span>
  );
}

/** Under a report's numbers: what the seal means. */
export function SealNote() {
  return (
    <div className="seal-note">
      <VerifiedSeal size={52} label="" />
      <p>
        <strong>Vues vérifiées par Viewzo.</strong> L’équipe contrôle chaque
        publication : le lien, la capture et les chiffres. Une vue douteuse
        n’est ni comptée ni facturée.
      </p>
    </div>
  );
}
