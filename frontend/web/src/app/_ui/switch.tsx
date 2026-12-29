"use client";

/** On or off, saved at once. */
export function Switch({
  label,
  checked,
  disabled,
  onChange,
}: {
  // Read aloud: the switch stands in a table or next to its name.
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <i />
    </button>
  );
}
