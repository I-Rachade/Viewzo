"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useState } from "react";
import { authApi, setToken } from "@/lib/api";
import { AuthScreen } from "../_auth/auth-screen";
import { CodeField } from "../_auth/code-field";
import { ContactField, showContact, useContact } from "../_auth/contact-field";
import { NewPasswordField, isStrongPassword } from "../_auth/password-input";
import { SupportCard } from "../_auth/support-card";
import { useAction } from "../_auth/use-action";
import { useResend } from "../_auth/use-resend";

export default function ForgotPasswordPage() {
  return (
    <Suspense>
      <ForgotPassword />
    </Suspense>
  );
}

// The number or e-mail, then the code with the new password.
function ForgotPassword() {
  const router = useRouter();
  const params = useSearchParams();
  // Sent here from the login when an old account has no password yet.
  const first = params.get("premier") === "1";
  const contact = useContact(params.get("identifiant") ?? "");
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, setError, run } = useAction();
  const resend = useResend();

  function sendCode() {
    run(async () => {
      await authApi.forgotPassword(contact.value);
      resend.markSent();
      setSent(true);
      setCode("");
    });
  }

  function reset(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      const res = await authApi.resetPassword(contact.value, code, password);
      setToken(res.accessToken);
      router.push("/dashboard");
    });
  }

  const problem = error && (
    <p className="error" role="alert">
      {error}
    </p>
  );
  return (
    <AuthScreen
      title={
        sent
          ? "Entre le code reçu"
          : first
            ? "Choisis ton mot de passe"
            : "Mot de passe oublié"
      }
      hint={
        sent ? (
          <>
            Si un compte existe, le code est envoyé à{" "}
            <b>{showContact(contact.value)}</b>.
          </>
        ) : first ? (
          "Ton compte n’a pas encore de mot de passe. Reçois un code pour en créer un."
        ) : (
          "Reçois un code, puis choisis un nouveau mot de passe."
        )
      }
      promise="On te remet dans ton compte."
      text="Ton argent et tes publications ne bougent pas."
      onBack={
        sent
          ? () => {
              setError(null);
              setSent(false);
            }
          : undefined
      }
    >
      {sent ? (
        <form className="stack" onSubmit={reset}>
          <CodeField
            value={code}
            onChange={setCode}
            waitMs={resend.waitMs}
            busy={busy}
            onResend={sendCode}
          />
          <NewPasswordField value={password} onChange={setPassword} />
          {problem}
          <button
            disabled={busy || code.length < 6 || !isStrongPassword(password)}
          >
            Continuer
          </button>
        </form>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            sendCode();
          }}
        >
          <ContactField contact={contact} />
          {problem}
          <button disabled={busy || !contact.ready}>Recevoir un code</button>
        </form>
      )}
      <SupportCard
        title="Tu n’as plus ce numéro ?"
        text="Écris à l’équipe. Elle vérifie ton identité avant de changer le numéro."
        message="Bonjour, je n’ai plus mon numéro Viewzo."
      />
      <div className="auth-links">
        <Link href="/login">Retour à la connexion</Link>
      </div>
    </AuthScreen>
  );
}
