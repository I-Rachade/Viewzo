import { Icon, IconName } from "../_shell/icons";

export type Role = "CREATOR" | "ADVERTISER";

const ROLES: { role: Role; title: string; hint: string; icon: IconName }[] = [
  {
    role: "CREATOR",
    title: "Créateur",
    hint: "Gagner avec mes vues",
    icon: "trend",
  },
  {
    role: "ADVERTISER",
    title: "Annonceur",
    hint: "Faire connaître ma marque",
    icon: "megaphone",
  },
];

// Starting profile; the other one can be added later in the profile.
export function RolePicker({
  value,
  onChange,
}: {
  value: Role | null;
  onChange: (role: Role) => void;
}) {
  return (
    <div className="role-pick" role="radiogroup" aria-label="Ton profil">
      {ROLES.map((r) => (
        <button
          key={r.role}
          type="button"
          role="radio"
          aria-checked={value === r.role}
          className={`role-card${value === r.role ? " selected" : ""}`}
          onClick={() => onChange(r.role)}
        >
          <span className="role-icon">
            <Icon name={r.icon} size={22} />
          </span>
          <span className="role-text">
            <strong>{r.title}</strong>
            <small>{r.hint}</small>
          </span>
        </button>
      ))}
    </div>
  );
}
