"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useState } from "react";
import { authApi, GoogleSignup, setToken } from "@/lib/api";
import { LoadingCard } from "../loading-card";
import { AuthScreen } from "../_auth/auth-screen";
import { GOOGLE_SIGNUP_KEY, GoogleButton } from "../_auth/google-button";
import { PasswordInput } from "../_auth/password-input";
import { fullNumber, PhoneField } from "../_auth/phone-field";
import { useAction } from "../_auth/use-action";

type Kind = "phone" | "email";

export default function LoginPage() {
  return (
    <Suspense fallback={<LoadingCard />}>
      <Login />
    </Suspense>
  );
}

// Number or e-mail with the password, or Google.
function Login() {
  const router = useRouter();
  const [kind, setKind] = useState<Kind>(
    useSearchParams().get("mode") === "email" ? "email" : "phone",
  );
  const [country, setCountry] = useState("TG");
  const [number, setNumber] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, run } = useAction();

  const identifier = kind === "phone" ? fullNumber(country, number) : email;

  function login(e: FormEvent) {
    e.preventDefault();
    run(
      async () => {
        const res = await authApi.login(identifier, password);
        setToken(res.accessToken);
        router.push("/dashboard");
      },
      (err) => {
        // Accounts from the code-only login set their password first.
        if (err.code !== "PASSWORD_NOT_SET") return false;
        router.push(
          `/mot-de-passe-oublie?premier=1&identifiant=${encodeURIComponent(identifier)}`,
        );
        return true;
      },
    );
  }

  // A new Google address finishes its sign-up on /inscription.
  function googleSignup(signup: GoogleSignup) {
    try {
      sessionStorage.setItem(GOOGLE_SIGNUP_KEY, JSON.stringify(signup));
    } catch {
      // Storage blocked: /inscription starts with the number instead.
    }
    router.push("/inscription");
  }

  return (
    <AuthScreen title="Connexion">
      <form className="stack" onSubmit={login}>
        <div className="segmented" role="tablist">
          {(["phone", "email"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={kind === k}
              className={kind === k ? "selected" : ""}
              onClick={() => setKind(k)}
            >
              {k === "phone" ? "Téléphone" : "E-mail"}
            </button>
          ))}
        </div>
        {kind === "phone" ? (
          <PhoneField
            country={country}
            onCountry={setCountry}
            value={number}
            onChange={setNumber}
          />
        ) : (
          <label>
            Ton adresse e-mail
            <input
              type="email"
              autoComplete="email"
              placeholder="toi@exemple.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </label>
        )}
        <PasswordInput
          label="Mot de passe"
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
        />
        <Link className="auth-forgot" href="/mot-de-passe-oublie">
          Mot de passe oublié ?
        </Link>
        <button disabled={busy}>Se connecter</button>
        <GoogleButton onSignup={googleSignup} />
      </form>
      {error && <p className="error">{error}</p>}
      <p className="auth-foot">
        Pas encore de compte ?{" "}
        <Link href="/inscription">Commencer avec ton numéro</Link>
      </p>
    </AuthScreen>
  );
}
