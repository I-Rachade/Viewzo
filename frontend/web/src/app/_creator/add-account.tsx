"use client";

import { FormEvent, useState } from "react";
import { NETWORK_LABELS, SocialNetwork } from "@/lib/api";

/** The network, the name on it, and the promise that it is theirs. */
export function AddAccountForm({
  networks,
  first,
  phone,
  busy,
  error,
  onSubmit,
}: {
  networks: SocialNetwork[];
  first: SocialNetwork;
  phone: string;
  busy: boolean;
  error: string | null;
  onSubmit: (input: {
    network: SocialNetwork;
    handle: string;
    followers?: number;
    notAnonymous: boolean;
  }) => void;
}) {
  const [network, setNetwork] = useState(first);
  const statut = network === "WHATSAPP_STATUS";
  const [handle, setHandle] = useState(statut ? phone : "");
  const [followers, setFollowers] = useState("");
  const [mine, setMine] = useState(false);

  function submit(e: FormEvent) {
    e.preventDefault();
    onSubmit({
      network,
      handle: handle.trim(),
      ...(followers ? { followers: Number(followers) } : {}),
      notAnonymous: mine,
    });
  }

  return (
    <form className="stack" onSubmit={submit}>
      <label>
        Réseau
        <select
          value={network}
          onChange={(e) => {
            const next = e.target.value as SocialNetwork;
            setNetwork(next);
            setHandle(next === "WHATSAPP_STATUS" ? phone : "");
          }}
        >
          {networks.map((n) => (
            <option key={n} value={n}>
              {NETWORK_LABELS[n]}
            </option>
          ))}
        </select>
      </label>
      <label>
        {statut ? "Numéro WhatsApp" : "Nom du compte ou lien du profil"}
        <input
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          placeholder={statut ? "+228 90 12 34 56" : "@moncompte"}
          inputMode={statut ? "tel" : "url"}
          autoCapitalize="none"
          minLength={2}
          maxLength={200}
          required
        />
      </label>
      <label>
        {statut
          ? "Vues par statut, en moyenne (facultatif)"
          : "Nombre d’abonnés (facultatif)"}
        <input
          type="number"
          inputMode="numeric"
          min={0}
          value={followers}
          onChange={(e) => setFollowers(e.target.value)}
        />
        <small className="hint">
          Il faut {statut ? "300 vues par statut" : "1 000 abonnés"}. L’équipe le
          vérifie.
        </small>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={mine}
          onChange={(e) => setMine(e.target.checked)}
          required
        />
        Ce compte est à moi, et on y voit mon nom ou ma photo.
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <button disabled={busy || !mine || handle.trim().length < 2}>
        {busy ? "Un instant…" : "Ajouter ce compte"}
      </button>
    </form>
  );
}
