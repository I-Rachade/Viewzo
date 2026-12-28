import Link from "next/link";

/** "J'ai 18 ans ou plus et j'accepte les conditions", at sign-up and once for older accounts. */
export function TermsCheck({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="stack terms-check">
      <label className="check">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          required
        />
        <span>
          J’ai 18 ans ou plus et j’accepte les{" "}
          <Link href="/conditions" target="_blank">
            conditions
          </Link>
        </span>
      </label>
      <p className="hint">
        Ce que Viewzo garde sur toi est écrit dans la page{" "}
        <Link href="/confidentialite" target="_blank">
          Confidentialité
        </Link>
        .
      </p>
    </div>
  );
}
