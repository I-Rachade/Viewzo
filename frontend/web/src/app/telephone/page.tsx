"use client";

import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";
import { authApi } from "@/lib/api";
import { countryName } from "../country-select";
import { useRequireUser, useSession } from "../_shell/session";
import { AuthScreen } from "../_auth/auth-screen";
import { CodeField } from "../_auth/code-field";
import { fullNumber, PhoneField, showNumber } from "../_auth/phone-field";
import { useAction } from "../_auth/use-action";
import { useResend } from "../_auth/use-resend";

// A creator signed up with an e-mail confirms a phone number here before
// doing anything else as a creator.
export default function PhonePage() {
  const router = useRouter();
  const user = useRequireUser();
  const { updateUser, setMode, logout } = useSession();
  const [country, setCountry] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const { busy, error, setError, run } = useAction();
  const resend = useResend();

  useEffect(() => {
    if (user && !user.phoneRequired) router.replace("/dashboard");
  }, [user, router]);

  if (!user) return null;
  const number = fullNumber(country ?? user.country, phone);

  function sendCode() {
    run(async () => {
      const res = await authApi.contactRequest(number);
      resend.markSent();
      setSentTo(res.sentTo);
      setCode("");
    });
  }

  function submitPhone(e: FormEvent) {
    e.preventDefault();
    sendCode();
  }

  function submitCode(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      updateUser(await authApi.contactVerify(number, code));
      router.replace("/dashboard");
    });
  }

  const problem = error && (
    <p className="error" role="alert">
      {error}
    </p>
  );
  const isAdvertiser = user.profiles.some((p) => p.type === "ADVERTISER");

  return (
    <AuthScreen
      title={sentTo === null ? "Ajoute ton numéro" : "Entre le code reçu"}
      hint={
        sentTo === null ? (
          <>
            Pays de ton compte : {countryName(user.country)}. Le numéro doit
            être de ce pays.
          </>
        ) : (
          <>
            Envoyé par SMS au <b>{showNumber(sentTo)}</b>.
          </>
        )
      }
      promise="Une dernière étape."
      text="Ton numéro sert à te connecter et à recevoir ton argent."
      onBack={
        sentTo === null
          ? undefined
          : () => {
              setError(null);
              setSentTo(null);
            }
      }
    >
      {sentTo === null ? (
        <form className="stack" onSubmit={submitPhone}>
          <PhoneField
            country={country ?? user.country}
            onCountry={setCountry}
            value={phone}
            onChange={setPhone}
          />
          {problem}
          <button disabled={busy || !phone.trim()}>Recevoir un code</button>
        </form>
      ) : (
        <form className="stack" onSubmit={submitCode}>
          <CodeField
            value={code}
            onChange={setCode}
            waitMs={resend.waitMs}
            busy={busy}
            onResend={sendCode}
          />
          {problem}
          <button disabled={busy || code.length < 6}>Continuer</button>
        </form>
      )}

      <div className="auth-links">
        {isAdvertiser && (
          <button
            type="button"
            className="link"
            onClick={() => {
              setMode("ADVERTISER");
              router.replace("/dashboard");
            }}
          >
            Continuer en annonceur
          </button>
        )}
        <button
          type="button"
          className="link"
          onClick={() => {
            logout();
            router.replace("/login");
          }}
        >
          Se déconnecter
        </button>
      </div>
    </AuthScreen>
  );
}
