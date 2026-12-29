"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { useSession } from "../_shell/session";

/** Asked once to people who signed up before the first name existed. */
export function FirstName() {
  const { user, updateUser } = useSession();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!user || user.firstName) return null;
  return (
    <form
      className="panel"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          updateUser(await api.setFirstName(value));
        } catch (err) {
          setError((err as Error).message);
          setBusy(false);
        }
      }}
    >
      <label>
        Comment t’appelles-tu ?
        <span className="link-line">
          <input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="Ton prénom"
            autoComplete="given-name"
            maxLength={40}
            required
          />
          <button disabled={busy || !value.trim()}>Enregistrer</button>
        </span>
      </label>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}
