"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useEffect, useState } from "react";
import { authApi, GoogleSignup, setToken } from "@/lib/api";
import { CountrySelect } from "../country-select";
import { LoadingCard } from "../loading-card";
import { AuthScreen } from "../_auth/auth-screen";
import { CodeField } from "../_auth/code-field";
import { GOOGLE_SIGNUP_KEY, GoogleButton } from "../_auth/google-button";
import {
  NewPasswordFields,
  PasswordInput,
  passwordsReady,
} from "../_auth/password-input";
import { fullNumber, PhoneField, showNumber } from "../_auth/phone-field";
import { Recap } from "../_auth/recap";
import { Role, RolePicker } from "../_auth/role-picker";
import { useAction } from "../_auth/use-action";
import { useResend } from "../_auth/use-resend";

// The way in: the phone number first. A known number logs in with its
// password; a new one gives its profile, first name and e-mail, proves the
// number with an SMS code and sets a password. Google is the other way in.
type Step = "phone" | "login" | "details" | "code" | "password" | "google";

const TITLES: Record<Step, string> = {
  phone: "Bienvenue",
  login: "Connexion",
  details: "Créer ton compte",
  code: "Vérification",
  password: "Ton mot de passe",
  google: "Créer ton compte",
};

export default function WelcomePage() {
  return (
    <Suspense fallback={<LoadingCard />}>
      <Welcome />
    </Suspense>
  );
}

function Welcome() {
  const router = useRouter();
  // The home page's cards already say which profile to start with.
  const asked = useSearchParams().get("profil");
  const [step, setStep] = useState<Step>("phone");
  const [country, setCountry] = useState("TG");
  const [number, setNumber] = useState("");
  const [phone, setPhone] = useState("");
  const [role, setRole] = useState<Role | null>(
    asked === "CREATOR" || asked === "ADVERTISER" ? asked : null,
  );
  const [firstName, setFirstName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [ticket, setTicket] = useState("");
  const [google, setGoogle] = useState<GoogleSignup | null>(null);
  const { busy, error, run } = useAction();
  const resend = useResend();

  // A Google sign-up started on the login page continues here.
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(GOOGLE_SIGNUP_KEY);
      if (!saved) return;
      sessionStorage.removeItem(GOOGLE_SIGNUP_KEY);
      startGoogle(JSON.parse(saved) as GoogleSignup);
    } catch {
      // Nothing saved or storage blocked: start with the number.
    }
  }, []);

  function startGoogle(signup: GoogleSignup) {
    setGoogle(signup);
    setFirstName((name) => name || signup.firstName || "");
    setStep("google");
  }

  function go(next: Step) {
    setPassword("");
    setConfirm("");
    setStep(next);
  }

  function submitPhone(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      const res = await authApi.phoneCheck(fullNumber(country, number));
      setPhone(res.phone);
      setTicket("");
      if (!res.exists) return go("details");
      if (res.hasPassword) return go("login");
      // Accounts from the code-only login set their password first.
      router.push(
        `/mot-de-passe-oublie?premier=1&identifiant=${encodeURIComponent(res.phone)}`,
      );
    });
  }

  function submitLogin(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      const res = await authApi.login(phone, password);
      setToken(res.accessToken);
      router.push("/dashboard");
    });
  }

  function sendCode() {
    run(async () => {
      const res = await authApi.registerStart(phone);
      resend.markSent();
      setSentTo(
        res.sentTo.startsWith("+") ? showNumber(res.sentTo) : res.sentTo,
      );
      setCode("");
      setStep("code");
    });
  }

  function submitDetails(e: FormEvent) {
    e.preventDefault();
    // The number is already proven when coming back to change the e-mail.
    if (ticket) go("password");
    else sendCode();
  }

  function submitCode(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      const res = await authApi.registerVerify(phone, code);
      setTicket(res.ticket);
      go("password");
    });
  }

  function submitPassword(e: FormEvent) {
    e.preventDefault();
    run(
      async () => {
        const res = await authApi.registerComplete({
          ticket,
          password,
          role: role!,
          firstName,
          email: email.trim() || undefined,
        });
        setToken(res.accessToken);
        router.push("/dashboard");
      },
      (err) => {
        // The e-mail belongs to another account: change it, keep the code.
        if (err.status !== 409) return false;
        setStep("details");
        return false;
      },
    );
  }

  function submitGoogle(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      const res = await authApi.registerComplete({
        ticket: google!.ticket,
        role: role!,
        firstName,
        country,
      });
      setToken(res.accessToken);
      router.push(res.user.phoneRequired ? "/telephone" : "/dashboard");
    });
  }

  const detailsReady = !!role && !!firstName.trim() && !!email.trim();

  return (
    <AuthScreen title={TITLES[step]}>
      {step === "phone" && (
        <form className="stack" onSubmit={submitPhone}>
          <PhoneField
            country={country}
            onCountry={setCountry}
            value={number}
            onChange={setNumber}
          />
          <button disabled={busy || !number.trim()}>Continuer</button>
          <GoogleButton onSignup={startGoogle} />
          <Link className="button secondary" href="/login?mode=email">
            Se connecter avec l&apos;e-mail
          </Link>
        </form>
      )}

      {step === "login" && (
        <form className="stack" onSubmit={submitLogin}>
          <Recap text={showNumber(phone)} onChange={() => go("phone")} />
          <PasswordInput
            label="Mot de passe"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
          />
          <Link
            className="auth-forgot"
            href={`/mot-de-passe-oublie?identifiant=${encodeURIComponent(phone)}`}
          >
            Mot de passe oublié ?
          </Link>
          <button disabled={busy || !password}>Se connecter</button>
        </form>
      )}

      {step === "details" && (
        <form className="stack" onSubmit={submitDetails}>
          <Recap text={showNumber(phone)} onChange={() => go("phone")} />
          <RolePicker value={role} onChange={setRole} />
          <label>
            Ton prénom
            <input
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              autoComplete="given-name"
              maxLength={40}
              required
            />
          </label>
          <label>
            Ton adresse e-mail
            <input
              type="email"
              autoComplete="email"
              placeholder="toi@exemple.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              maxLength={254}
              required
            />
          </label>
          <button disabled={busy || !detailsReady}>
            {ticket ? "Continuer" : "Recevoir le code par SMS"}
          </button>
        </form>
      )}

      {step === "code" && (
        <form className="stack" onSubmit={submitCode}>
          <Recap text={showNumber(phone)} onChange={() => go("details")} />
          <CodeField
            sentTo={sentTo}
            value={code}
            onChange={setCode}
            waitMs={resend.waitMs}
            busy={busy}
            onResend={sendCode}
          />
          <button disabled={busy}>Valider</button>
        </form>
      )}

      {step === "password" && (
        <form className="stack" onSubmit={submitPassword}>
          <Recap text={`${showNumber(phone)} · numéro vérifié`} />
          <NewPasswordFields
            password={password}
            confirm={confirm}
            onPassword={setPassword}
            onConfirm={setConfirm}
          />
          <button disabled={busy || !passwordsReady(password, confirm)}>
            Créer mon compte
          </button>
        </form>
      )}

      {step === "google" && google && (
        <form className="stack" onSubmit={submitGoogle}>
          <Recap text={google.email} onChange={() => go("phone")} />
          <RolePicker value={role} onChange={setRole} />
          <label>
            Ton prénom
            <input
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              autoComplete="given-name"
              maxLength={40}
              required
            />
          </label>
          <label>
            Pays
            <CountrySelect value={country} onChange={setCountry} required />
          </label>
          <button disabled={busy || !role || !firstName.trim()}>
            Créer mon compte
          </button>
        </form>
      )}

      {error && <p className="error">{error}</p>}
    </AuthScreen>
  );
}
