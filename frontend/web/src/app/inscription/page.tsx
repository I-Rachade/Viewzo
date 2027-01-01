"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useState } from "react";
import { parsePhoneNumberFromString } from "libphonenumber-js/min";
import { ApiError, authApi, countriesApi, setToken } from "@/lib/api";
import { inCountry } from "../country-select";
import { AuthScreen } from "../_auth/auth-screen";
import { CodeField } from "../_auth/code-field";
import { isStrongPassword, NewPasswordField } from "../_auth/password-input";
import { fullNumber, PhoneField, showNumber } from "../_auth/phone-field";
import { Role, RolePicker } from "../_auth/role-picker";
import { TermsCheck } from "../_auth/terms-check";
import { useAction } from "../_auth/use-action";
import { useResend } from "../_auth/use-resend";
import { LoadingCard } from "../loading-card";

// Three steps: the number, the code that proves it, then who they are.
type Step = "phone" | "code" | "details";
const NUMBER: Record<Step, number> = { phone: 1, code: 2, details: 3 };

export default function SignUpPage() {
  return (
    <Suspense fallback={<LoadingCard />}>
      <SignUp />
    </Suspense>
  );
}

function SignUp() {
  const router = useRouter();
  // The home page's buttons already say which profile to start with.
  const asked = useSearchParams().get("profil");
  const [step, setStep] = useState<Step>("phone");
  const [country, setCountry] = useState("TG");
  const [number, setNumber] = useState("");
  const [terms, setTerms] = useState(false);
  const [phone, setPhone] = useState("");
  // A number that already has an account.
  const [known, setKnown] = useState(false);
  // A number from a country Viewzo has not opened yet, then once on the waiting list.
  const [closed, setClosed] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [code, setCode] = useState("");
  const [ticket, setTicket] = useState("");
  const [role, setRole] = useState<Role | null>(
    asked === "CREATOR" || asked === "ADVERTISER" ? asked : null,
  );
  const [firstName, setFirstName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, setError, run } = useAction();
  const resend = useResend();

  async function sendCode(to: string) {
    await authApi.registerStart(to);
    resend.markSent();
    setCode("");
    setStep("code");
  }

  function submitPhone(e: FormEvent) {
    e.preventDefault();
    const typed = fullNumber(country, number);
    run(
      async () => {
        const res = await authApi.phoneCheck(typed);
        setPhone(res.phone);
        setKnown(res.exists);
        if (!res.exists) await sendCode(res.phone);
      },
      (err: ApiError) => {
        if (err.code !== "COUNTRY_NOT_ALLOWED") return false;
        setClosed(parsePhoneNumberFromString(typed)?.country ?? country);
        return true;
      },
    );
  }

  function joinWaitlist() {
    run(async () => {
      await countriesApi.joinWaitlist(fullNumber(country, number));
      setWaiting(true);
    });
  }

  function changed() {
    setKnown(false);
    setClosed(null);
    setWaiting(false);
  }

  function submitCode(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      setTicket((await authApi.registerVerify(phone, code)).ticket);
      setStep("details");
    });
  }

  function submitDetails(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      const res = await authApi.registerComplete({
        ticket,
        password,
        role: role!,
        firstName: firstName.trim(),
        email: email.trim() || undefined,
        acceptTerms: terms,
      });
      setToken(res.accessToken);
      router.push("/dashboard");
    });
  }

  const problem = error && (
    <p className="error" role="alert">
      {error}
    </p>
  );
  const frame = {
    promise: "Tes vues, payées.",
    step: { now: NUMBER[step], of: 3 },
  };

  if (step === "code") {
    return (
      <AuthScreen
        {...frame}
        title="Entre le code reçu"
        hint={
          <>
            Envoyé par SMS au <b>{showNumber(phone)}</b>.
          </>
        }
        onBack={() => {
          setError(null);
          setStep("phone");
        }}
      >
        <form className="stack" onSubmit={submitCode}>
          <CodeField
            value={code}
            onChange={setCode}
            waitMs={resend.waitMs}
            busy={busy}
            onResend={() => run(() => sendCode(phone))}
          />
          {problem}
          <button disabled={busy || code.length < 6}>Continuer</button>
        </form>
      </AuthScreen>
    );
  }

  if (step === "details") {
    return (
      <AuthScreen {...frame} title="Que veux-tu faire ?">
        <form className="stack" onSubmit={submitDetails}>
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
          <NewPasswordField
            label="Ton mot de passe"
            value={password}
            onChange={setPassword}
          />
          <label>
            E-mail (facultatif)
            <input
              type="email"
              autoComplete="email"
              placeholder="Pour recevoir tes reçus"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              maxLength={254}
            />
            <small className="hint muted">Tu peux l’ajouter plus tard.</small>
          </label>
          {problem}
          <button
            disabled={
              busy || !role || !firstName.trim() || !isStrongPassword(password)
            }
          >
            Créer mon compte
          </button>
        </form>
      </AuthScreen>
    );
  }

  return (
    <AuthScreen
      {...frame}
      title="Ton numéro"
      hint="Il sert à te connecter et à être payé."
    >
      <form className="stack" onSubmit={submitPhone}>
        <PhoneField
          country={country}
          onCountry={(c) => {
            setCountry(c);
            changed();
          }}
          value={number}
          onChange={(v) => {
            setNumber(v);
            changed();
          }}
        />
        {!closed && <TermsCheck checked={terms} onChange={setTerms} />}
        {problem}
        {closed ? (
          waiting ? (
            <p className="note">
              C’est noté. On t’envoie un message dès que Viewzo ouvre{" "}
              {inCountry(closed)}.
            </p>
          ) : (
            <>
              <p className="note">
                Viewzo arrive bientôt {inCountry(closed)}. Nous ouvrons pays par
                pays, en commençant par le Togo. Laisse ton numéro : tu seras
                parmi les premiers prévenus.
              </p>
              <button type="button" disabled={busy} onClick={joinWaitlist}>
                Me prévenir à l’ouverture
              </button>
            </>
          )
        ) : known ? (
          <>
            <p className="note">
              Ce numéro a déjà un compte Viewzo. Connecte-toi avec un code ou
              ton mot de passe.
            </p>
            <Link
              className="button"
              href={`/login?identifiant=${encodeURIComponent(phone)}`}
            >
              Me connecter
            </Link>
          </>
        ) : (
          <button disabled={busy || !number.trim() || !terms}>
            Recevoir un code
          </button>
        )}
      </form>
      <div className="auth-links" style={{ justifyContent: "center" }}>
        <Link href="/login">J’ai déjà un compte</Link>
      </div>
    </AuthScreen>
  );
}

