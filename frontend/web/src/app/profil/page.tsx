"use client";

import Link from "next/link";
import { FormEvent, ReactNode, useEffect, useState } from "react";
import {
  api,
  authApi,
  DeletionState,
  Device,
  formatFcfa,
  logout as endSession,
  PROFILE_LABELS,
  ProfileType,
  setToken,
  UserView,
} from "@/lib/api";
import { CodeField } from "../_auth/code-field";
import {
  NewPasswordFields,
  PasswordInput,
  passwordsReady,
} from "../_auth/password-input";
import { showNumber } from "../_auth/phone-field";
import { useAction } from "../_auth/use-action";
import { useResend } from "../_auth/use-resend";
import { Icon, IconName } from "../_shell/icons";
import { useRequireUser, useSession } from "../_shell/session";
import { LoadingCard } from "../loading-card";
import { Toast } from "../toast";
import styles from "./profil.module.css";

const COUNTRY_NAMES = new Intl.DisplayNames(["fr"], { type: "region" });
const DAY = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium" });
const SINCE = new Intl.RelativeTimeFormat("fr", { numeric: "auto" });

const PROFILE_HINTS: Partial<Record<ProfileType, string>> = {
  CREATOR: "Gagner de l’argent avec mes réseaux",
  ADVERTISER: "Lancer des campagnes",
};

/** "aujourd'hui", "hier", "il y a 3 jours", then the date. */
function lastSeen(iso: string) {
  const at = new Date(iso);
  const midnight = new Date().setHours(0, 0, 0, 0);
  const days = Math.ceil((midnight - at.getTime()) / 86_400_000);
  return days < 7 ? SINCE.format(-Math.max(0, days), "day") : DAY.format(at);
}

export default function ProfilePage() {
  const user = useRequireUser();
  const { updateUser } = useSession();
  const [toast, setToast] = useState<string | null>(null);
  if (!user) return <LoadingCard />;

  const saved = (message: string, updated?: UserView) => {
    if (updated) updateUser(updated);
    setToast(message);
  };
  return (
    <div className={`full ${styles.page}`}>
      <h1>Mon profil et sécurité</h1>
      <div className={styles.columns}>
        <div className={styles.column}>
          <Identity user={user} onSaved={saved} />
          <Profiles user={user} onSaved={saved} />
        </div>
        <div className={styles.column}>
          <Devices />
          <MyData user={user} />
        </div>
      </div>
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
    </div>
  );
}

type Saved = (message: string, updated?: UserView) => void;
type Field = "firstName" | "phone" | "email" | "password";

function Identity({ user, onSaved }: { user: UserView; onSaved: Saved }) {
  const [editing, setEditing] = useState<Field | null>(null);
  const verified = user.profiles.some((p) => p.level >= 2);
  const names = user.profiles.map((p) => PROFILE_LABELS[p.type]).join(", ");
  const country = COUNTRY_NAMES.of(user.country) ?? user.country;
  const close = () => setEditing(null);
  const done: Saved = (message, updated) => {
    close();
    onSaved(message, updated);
  };

  const row = (field: Field, label: string, value: ReactNode, action: string) => (
    <div className={styles.row}>
      <span>{label}</span>
      <strong>{value}</strong>
      <button
        type="button"
        className="link"
        aria-expanded={editing === field}
        aria-label={`${editing === field ? "Annuler" : action} : ${label}`}
        onClick={() => setEditing(editing === field ? null : field)}
      >
        {editing === field ? "Annuler" : action}
      </button>
    </div>
  );

  return (
    <section className="card">
      <div className={styles.head}>
        <span className={styles.face} aria-hidden="true">
          {(user.firstName ?? user.email ?? "V").slice(0, 1).toUpperCase()}
        </span>
        <div>
          <h2>{user.firstName ?? "Ton compte"}</h2>
          <p className="hint">
            {names && `${names} · `}inscrit n° {user.priorityRank} ({country})
          </p>
        </div>
        {verified ? (
          <span className="pill paid">Identité vérifiée</span>
        ) : (
          <Link className="pill pending" href="/identite">
            Vérifier mon identité
          </Link>
        )}
      </div>
      <div>
        {row("firstName", "Prénom", user.firstName ?? "Non renseigné", user.firstName ? "Changer" : "Ajouter")}
        {editing === "firstName" && <FirstNameForm user={user} onSaved={done} />}
        {row("phone", "Numéro", user.phone ? showNumber(user.phone) : "Non renseigné", user.phone ? "Changer" : "Ajouter")}
        {editing === "phone" && <ContactForm key="phone" kind="phone" user={user} onSaved={done} />}
        {row(
          "email",
          "E-mail",
          user.email ?? (user.pendingEmail ? `${user.pendingEmail} (à confirmer)` : "Non renseigné"),
          user.email ? "Changer" : user.pendingEmail ? "Confirmer" : "Ajouter",
        )}
        {editing === "email" && <ContactForm key="email" kind="email" user={user} onSaved={done} />}
        {user.hasPassword ? (
          row("password", "Mot de passe", "••••••••", "Changer")
        ) : (
          <div className={styles.row}>
            <span>Mot de passe</span>
            <strong>Non défini</strong>
            <Link href={firstPassword(user)}>Définir</Link>
          </div>
        )}
        {editing === "password" && <PasswordForm onSaved={done} />}
        <div className={styles.row}>
          <span>Langue</span>
          <strong>Français</strong>
        </div>
      </div>
    </section>
  );
}

// Accounts from the code-only login set their first password with a code.
const firstPassword = (user: UserView) =>
  `/mot-de-passe-oublie?premier=1&identifiant=${encodeURIComponent(user.phone ?? user.email ?? "")}`;

function FirstNameForm({ user, onSaved }: { user: UserView; onSaved: Saved }) {
  const [value, setValue] = useState(user.firstName ?? "");
  const { busy, error, run } = useAction();
  return (
    <form
      className={styles.edit}
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => onSaved("Prénom enregistré", await api.setFirstName(value)));
      }}
    >
      <label>
        Ton prénom
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          autoComplete="given-name"
          maxLength={40}
          required
        />
      </label>
      <button disabled={busy || !value.trim()}>Enregistrer</button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

// A new number or e-mail counts once its code is typed.
function ContactForm({
  kind,
  user,
  onSaved,
}: {
  kind: "phone" | "email";
  user: UserView;
  onSaved: Saved;
}) {
  const [value, setValue] = useState(
    (kind === "email" && user.pendingEmail) || "",
  );
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const { busy, error, run } = useAction();
  const resend = useResend();

  const sendCode = () =>
    run(async () => {
      const res = await authApi.contactRequest(value);
      resend.markSent();
      setSentTo(res.sentTo);
      setCode("");
    });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (sentTo === null) return void sendCode();
    run(async () =>
      onSaved(
        kind === "email" ? "E-mail confirmé" : "Numéro confirmé",
        await authApi.contactVerify(value, code),
      ),
    );
  }

  return (
    <form className={styles.edit} onSubmit={submit}>
      {sentTo === null ? (
        <>
          <label>
            {kind === "email" ? "Nouvelle adresse e-mail" : "Nouveau numéro"}
            <input
              type={kind === "email" ? "email" : "tel"}
              autoComplete={kind === "email" ? "email" : "tel"}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              required
            />
          </label>
          {kind === "phone" && (
            <p className="hint">
              Un numéro du même pays que ton compte. Il servira aussi à te
              connecter.
            </p>
          )}
          <button disabled={busy || !value.trim()}>Recevoir un code</button>
        </>
      ) : (
        <>
          <CodeField
            sentTo={sentTo}
            value={code}
            onChange={setCode}
            waitMs={resend.waitMs}
            busy={busy}
            onResend={sendCode}
          />
          <button disabled={busy}>Valider</button>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </form>
  );
}

function PasswordForm({ onSaved }: { onSaved: Saved }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const { busy, error, run } = useAction();
  return (
    <form
      className={styles.edit}
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          const res = await authApi.changePassword(current, password);
          setToken(res.accessToken);
          onSaved("Mot de passe changé. Tes autres appareils sont déconnectés.");
        });
      }}
    >
      <PasswordInput
        label="Mot de passe actuel"
        value={current}
        onChange={setCurrent}
        autoComplete="current-password"
      />
      <NewPasswordFields
        password={password}
        confirm={confirm}
        onPassword={setPassword}
        onConfirm={setConfirm}
      />
      <button disabled={busy || !current || !passwordsReady(password, confirm)}>
        Changer le mot de passe
      </button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

function Tile({ icon, tone }: { icon: IconName; tone?: "good" | "danger" }) {
  return (
    <span className={`${styles.tile} ${tone ? styles[tone] : ""}`}>
      <Icon name={icon} />
    </span>
  );
}

function Profiles({ user, onSaved }: { user: UserView; onSaved: Saved }) {
  const { busy, error, run } = useAction();
  const others = user.profiles
    .map((p) => p.type)
    .filter((t) => t !== "CREATOR" && t !== "ADVERTISER");
  const shown: ProfileType[] = ["CREATOR", "ADVERTISER", ...others];
  return (
    <section className="card">
      <h2>Profils</h2>
      <div>
        {shown.map((type) => {
          const profile = user.profiles.find((p) => p.type === type);
          return (
            <div key={type} className={styles.item}>
              <Tile icon={type === "ADVERTISER" ? "megaphone" : "chart"} />
              <div>
                <strong>{PROFILE_LABELS[type]}</strong>
                <small>{profile ? "Actif" : PROFILE_HINTS[type]}</small>
              </div>
              {profile ? (
                <span className="pill paid">Niveau {profile.level}</span>
              ) : (
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    run(async () =>
                      onSaved(
                        `Profil ${PROFILE_LABELS[type]} activé`,
                        await api.activateProfile(type),
                      ),
                    )
                  }
                >
                  Activer
                </button>
              )}
            </div>
          );
        })}
      </div>
      {error && <p className="error">{error}</p>}
    </section>
  );
}

const DEVICE_ICONS: Record<Device["kind"], IconName> = {
  APP: "phone",
  PHONE: "phone",
  COMPUTER: "computer",
};

function Devices() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const { busy, error, run } = useAction();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api.devices().then(setDevices, () => setFailed(true));
  }, []);

  // The device in use first, then the last seen.
  const sorted = [...(devices ?? [])].sort(
    (a, b) => Number(b.current) - Number(a.current),
  );
  const end = (action: () => Promise<void>) =>
    run(async () => {
      await action();
      setDevices(await api.devices());
    });

  return (
    <section className="card">
      <h2>Appareils connectés</h2>
      {!devices && !failed && <div className="skeleton" />}
      {failed && <p className="error">La liste n’a pas pu être chargée.</p>}
      <div>
        {sorted.map((d) => (
          <div key={d.id} className={styles.item}>
            <Tile
              icon={DEVICE_ICONS[d.kind]}
              tone={d.current ? "good" : undefined}
            />
            <div>
              <strong>{d.current ? "Cet appareil" : d.label}</strong>
              <small>{d.current ? d.label : `Vu ${lastSeen(d.lastUsedAt)}`}</small>
            </div>
            {d.current ? (
              <span className="pill paid">Actif</span>
            ) : (
              <button
                className={`link ${styles.dangerLink}`}
                disabled={busy}
                aria-label={`Déconnecter ${d.label}`}
                onClick={() => end(() => api.endDevice(d.id))}
              >
                Déconnecter
              </button>
            )}
          </div>
        ))}
      </div>
      {sorted.length > 1 && (
        <button
          className="secondary"
          disabled={busy}
          onClick={() => end(api.endOtherDevices)}
        >
          Déconnecter tous les autres
        </button>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}

function MyData({ user }: { user: UserView }) {
  const { busy, error, run } = useAction();
  const [deletion, setDeletion] = useState<DeletionState | null>(null);

  const download = () =>
    run(async () => {
      const url = URL.createObjectURL(await api.exportData());
      const a = document.createElement("a");
      a.href = url;
      a.download = `viewzo-mes-donnees-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    });

  return (
    <section className="card">
      <h2>Mes données</h2>
      <div>
        <button className={styles.action} disabled={busy} onClick={download}>
          <Tile icon="file" />
          <span>
            <strong>Télécharger mes données</strong>
            <small>Un fichier avec ton activité</small>
          </span>
          <Icon name="chevron" />
        </button>
        <button
          className={styles.action}
          disabled={busy}
          aria-expanded={!!deletion}
          onClick={() =>
            deletion
              ? setDeletion(null)
              : run(async () => setDeletion(await api.deletion()))
          }
        >
          <Tile icon="trash" tone="danger" />
          <span>
            <strong>Supprimer mon compte</strong>
            <small>Retire d’abord ton argent</small>
          </span>
          <Icon name="chevron" />
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {deletion && (
        <Deletion
          key={deletion.blockers.length}
          state={deletion}
          user={user}
          onClose={() => setDeletion(null)}
        />
      )}
      <p className="hint">
        Ce que Viewzo garde et combien de temps :{" "}
        <Link href="/confidentialite">Confidentialité</Link>
      </p>
    </section>
  );
}

function Deletion({
  state,
  user,
  onClose,
}: {
  state: DeletionState;
  user: UserView;
  onClose: () => void;
}) {
  const [password, setPassword] = useState("");
  const { busy, error, run } = useAction();

  if (state.blockers.length) {
    return (
      <div className="summary">
        <strong>Avant de supprimer ton compte</strong>
        <ul className={styles.blockers}>
          {state.blockers.map((b) => (
            <li key={b.message}>
              {b.message}
              {b.link && (
                <>
                  {" "}
                  <Link href={b.link}>Ouvrir</Link>
                </>
              )}
            </li>
          ))}
        </ul>
        <button className="secondary" onClick={onClose}>
          Fermer
        </button>
      </div>
    );
  }
  return (
    <form
      className={`summary ${styles.danger}`}
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          await api.deleteAccount(password);
          await endSession();
          // A full load: nothing of the account stays in this tab's memory.
          window.location.replace("/compte-supprime");
        });
      }}
    >
      <strong>Supprimer ton compte pour toujours ?</strong>
      <p>
        Ton nom, ton numéro, ton e-mail, tes réseaux, tes captures, tes fichiers
        et ta boutique sont effacés tout de suite. Personne ne pourra les
        remettre. Tes paiements restent pour la comptabilité.
      </p>
      {state.forfeited > 0 && (
        <p>
          Il te reste {formatFcfa(state.forfeited)}, moins que le retrait
          minimum : cette somme est perdue avec le compte.
        </p>
      )}
      {user.hasPassword ? (
        <>
          <PasswordInput
            label="Ton mot de passe, pour confirmer"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
          />
          <button className={styles.delete} disabled={busy || !password}>
            Supprimer mon compte
          </button>
        </>
      ) : (
        <p>
          <Link href={firstPassword(user)}>Définis d’abord un mot de passe</Link>{" "}
          pour confirmer que c’est toi.
        </p>
      )}
      <button type="button" className="secondary" onClick={onClose}>
        Garder mon compte
      </button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}
