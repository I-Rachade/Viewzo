"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  api,
  hasSession,
  PROFILE_LABELS,
  ProfileType,
  UserView,
} from "@/lib/api";

const COUNTRY_NAMES = new Intl.DisplayNames(["fr"], { type: "region" });

export default function DashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState<UserView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!hasSession()) {
      router.replace("/login");
      return;
    }
    api
      .me()
      .then(setUser)
      .catch((e) => {
        // Only an expired session leads back to the login page.
        if (!hasSession()) router.replace("/login");
        else setError((e as Error).message);
      });
  }, [router]);

  async function activate(type: ProfileType) {
    try {
      setUser(await api.activateProfile(type));
    } catch (e) {
      setError((e as Error).message);
    }
  }


  if (!user) {
    return (
      <div className="card">
        <div className="skeleton" style={{ width: "60%" }} />
        <div className="skeleton" />
        <div className="skeleton" style={{ width: "40%" }} />
      </div>
    );
  }

  const active = new Set(user.profiles.map((p) => p.type));

  return (
    <div className="card stagger">
      <h1>{user.firstName ? `Bonjour ${user.firstName}` : "Bienvenue"}</h1>
      {!user.firstName && <FirstNameForm onSaved={setUser} />}
      <p>
        Tu es inscrit n° {user.priorityRank} au{" "}
        {COUNTRY_NAMES.of(user.country) ?? user.country}.
      </p>
      {user.isFounder && <span className="badge">Badge Fondateur</span>}

      <h2>Mes profils</h2>
      {(Object.keys(PROFILE_LABELS) as ProfileType[]).map((type) =>
        active.has(type) ? (
          <div key={type} className="line">
            <span>{PROFILE_LABELS[type]}</span>
            <span className="pill paid">
              Niveau {user.profiles.find((p) => p.type === type)?.level}
            </span>
          </div>
        ) : (
          <button
            key={type}
            className="secondary"
            onClick={() => activate(type)}
          >
            Activer le profil {PROFILE_LABELS[type]}
          </button>
        ),
      )}
      {error && <p className="error">{error}</p>}

      <h2>Mon compte</h2>
      {(!user.email || !user.phone) && (
        <p>
          {user.email
            ? "Ajoute ton numéro"
            : user.pendingEmail
              ? "Confirme ton e-mail"
              : "Ajoute un e-mail"}{" "}
          pour retrouver ton compte si tu perds ton mot de passe.
        </p>
      )}
      <Link className="button secondary" href="/profil">
        Mon profil et sécurité
      </Link>
    </div>
  );
}

// Asked once to people who signed up before the first name existed.
function FirstNameForm({ onSaved }: { onSaved: (u: UserView) => void }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="row"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          onSaved(await api.setFirstName(value));
        } catch (err) {
          setError((err as Error).message);
          setBusy(false);
        }
      }}
    >
      <label>
        Comment t’appelles-tu ?
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Ton prénom"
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
