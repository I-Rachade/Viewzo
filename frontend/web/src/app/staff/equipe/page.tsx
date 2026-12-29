"use client";

import { FormEvent, useState } from "react";
import {
  CAN_MODERATE,
  CAN_PAY,
  contactOf,
  nameOf,
  STAFF_ROLE_LABELS,
  staffApi,
  StaffMember,
  StaffRole,
} from "@/lib/api";
import { day, plural } from "@/lib/format";
import { Icon } from "../../_shell/icons";
import { Modal } from "../../_ui/modal";
import { PageHead } from "../../_ui/page-head";
import { Empty } from "../../_ui/parts";
import { countryName, CountryMultiSelect } from "../../country-select";
import { LoadingCard } from "../../loading-card";
import { Toast } from "../../toast";
import { useAsk } from "../_sections/ask";
import { Initials } from "../_sections/parts";
import { useQueue } from "../_sections/use-queue";
import { useMember } from "../_sections/use-staff";

const ROLES = Object.keys(STAFF_ROLE_LABELS) as StaffRole[];
const ROLE_HINTS: Record<StaffRole, string> = {
  SUPER_ADMIN: "Peut tout faire, dans tous les pays.",
  COUNTRY_MANAGER: "Vérifie et tranche, dans ses pays seulement.",
  MODERATOR: "Vérifie publications, comptes, identités, campagnes et litiges.",
  FINANCE: "Envoie les retraits et voit les finances.",
  SUPPORT: "Lit les dossiers, écrit aux personnes, ne tranche rien.",
};

// The rights as the API applies them.
const RIGHTS: [string, StaffRole[]][] = [
  ["Publications, comptes, campagnes", CAN_MODERATE],
  ["Identités, litiges", CAN_MODERATE],
  ["Lives, Marché", CAN_MODERATE],
  ["Retraits, finances", CAN_PAY],
  ["Équipe, pays, modules, journal", ["SUPER_ADMIN"]],
  ["Lire les dossiers, écrire, noter", ROLES],
];
const COLUMNS: [StaffRole, string][] = [
  ["SUPER_ADMIN", "Admin"],
  ["COUNTRY_MANAGER", "Pays"],
  ["MODERATOR", "Modér."],
  ["FINANCE", "Finance"],
  ["SUPPORT", "Support"],
];

export default function TeamPage() {
  const me = useMember();
  if (!me) return <LoadingCard />;
  if (!me.admin) {
    return (
      <div className="page">
        <PageHead title="Équipe et rôles" />
        <section className="panel">
          <Empty icon="lock" title="Réservé aux super-admins" />
        </section>
      </div>
    );
  }
  return <Team selfId={me.id} />;
}

function Team({ selfId }: { selfId: string }) {
  const queue = useQueue(staffApi.members);
  const [editing, setEditing] = useState<StaffMember | "new" | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const { ask, dialog } = useAsk();

  async function remove(m: StaffMember) {
    const go = await ask({
      title: `Retirer ${nameOf(m)} de l’équipe ?`,
      text: "Ses accès au back-office s’arrêtent tout de suite. Son compte Viewzo reste.",
      action: "Retirer",
      danger: true,
    });
    if (go === null) return;
    setEditing(null);
    if (await queue.act(() => staffApi.removeMember(m.id))) {
      setToast("Membre retiré");
    }
  }

  return (
    <div className="page">
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
      <PageHead
        title="Équipe et rôles"
        hint={queue.items ? plural(queue.items.length, "personne") : undefined}
      >
        <button type="button" className="small" onClick={() => setEditing("new")}>
          <Icon name="plus" size={18} />
          Ajouter
        </button>
      </PageHead>
      {editing && (
        <MemberDialog
          member={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onRemove={remove}
          onDone={(text) => {
            setEditing(null);
            setToast(text);
            void queue.reload();
          }}
        />
      )}
      {dialog}
      {queue.error && (
        <p className="note refused" role="alert">
          {queue.error}
        </p>
      )}
      <div className="split even">
        <section className="panel">
          {!queue.items && <div className="skeleton" />}
          <ul className="list">
            {queue.items?.map((m) => (
              <li key={m.id} className="list-row member">
                <Initials name={nameOf(m)} />
                <div className="list-text">
                  <strong>{nameOf(m)}</strong>
                  <span>
                    {[
                      m.firstName && contactOf(m),
                      m.staffCountries.length
                        ? m.staffCountries.map(countryName).join(", ")
                        : "tous les pays",
                      `inscrit le ${day(m.createdAt)}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>
                <span className="pill">{STAFF_ROLE_LABELS[m.staffRole]}</span>
                {m.id === selfId ? (
                  <small className="muted">Toi</small>
                ) : (
                  <button
                    type="button"
                    className="small secondary"
                    disabled={queue.busy}
                    onClick={() => setEditing(m)}
                  >
                    Modifier
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
        <section className="panel">
          <h2>Qui peut faire quoi</h2>
          <div className="table-scroll">
            <table className="rights">
              <thead>
                <tr>
                  <th>
                    <span className="sr-only">Travail</span>
                  </th>
                  {COLUMNS.map(([r, name]) => (
                    <th key={r} scope="col" title={STAFF_ROLE_LABELS[r]}>
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {RIGHTS.map(([work, roles]) => (
                  <tr key={work}>
                    <th scope="row">{work}</th>
                    {COLUMNS.map(([r]) => (
                      <td key={r}>
                        {roles.includes(r) ? (
                          <>
                            <Icon name="check" size={18} />
                            <span className="sr-only">oui</span>
                          </>
                        ) : (
                          <>
                            <span aria-hidden="true">–</span>
                            <span className="sr-only">non</span>
                          </>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted">
            Personne ne décide sur son propre compte, sa campagne ou son retrait.
            Un gros retrait demande deux personnes de la finance.
          </p>
        </section>
      </div>
    </div>
  );
}

function MemberDialog({
  member,
  onClose,
  onDone,
  onRemove,
}: {
  // Null: someone new.
  member: StaffMember | null;
  onClose: () => void;
  onDone: (text: string) => void;
  onRemove: (member: StaffMember) => void;
}) {
  const [phone, setPhone] = useState("");
  const [role, setRole] = useState<StaffRole>(member?.staffRole ?? "MODERATOR");
  const [countries, setCountries] = useState<string[]>(member?.staffCountries ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    // No country: all of them.
    const rights = {
      staffRole: role,
      countries: role === "SUPER_ADMIN" ? [] : countries,
    };
    try {
      if (member) await staffApi.updateMember(member.id, rights);
      else await staffApi.addMember(phone, rights);
      onDone(member ? "Rôle modifié" : "Membre ajouté");
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal
      title={member ? `Rôle de ${nameOf(member)}` : "Ajouter quelqu’un"}
      onClose={onClose}
    >
      <form className="stack" onSubmit={save}>
        {!member && (
          <label>
            Numéro
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+228 90 00 00 00"
              required
            />
            <span className="hint">
              La personne doit d’abord avoir un compte Viewzo.
            </span>
          </label>
        )}
        <label>
          Rôle
          <select value={role} onChange={(e) => setRole(e.target.value as StaffRole)}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {STAFF_ROLE_LABELS[r]}
              </option>
            ))}
          </select>
          <span className="hint">{ROLE_HINTS[role]}</span>
        </label>
        {role !== "SUPER_ADMIN" && (
          <label>
            Pays
            <CountryMultiSelect
              value={countries}
              onChange={setCountries}
              emptyLabel={role === "COUNTRY_MANAGER" ? "Choisir" : "Tous les pays"}
              required={role === "COUNTRY_MANAGER"}
            />
          </label>
        )}
        {error && (
          <p className="note refused" role="alert">
            {error}
          </p>
        )}
        <button disabled={busy}>{member ? "Enregistrer" : "Ajouter"}</button>
        {member && (
          <button
            type="button"
            className="link danger-link"
            disabled={busy}
            onClick={() => onRemove(member)}
          >
            Retirer de l’équipe
          </button>
        )}
      </form>
    </Modal>
  );
}
