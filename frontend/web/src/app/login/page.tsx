"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useState } from "react";
import { authApi, setToken } from "@/lib/api";
import { AuthScreen } from "../_auth/auth-screen";
import { CodeField } from "../_auth/code-field";
import { ContactField, showContact, useContact } from "../_auth/contact-field";
import { PasswordInput } from "../_auth/password-input";
import { useAction } from "../_auth/use-action";
import { useResend } from "../_auth/use-resend";
import { Icon } from "../_shell/icons";
import { pageAfterLogin } from "../_shell/session";
import { LoadingCard } from "../loading-card";

const PROMISE = "Content de te revoir.";

export default function LoginPage() {
  return (
    <Suspense fallback={<LoadingCard />}>
      <Login />
    </Suspense>
  );
}

// A code on WhatsApp (or by e-mail), or the password.
function Login() {
  const router = useRouter();
  const params = useSearchParams();
  const contact = useContact(
    params.get("identifiant") ?? "",
    params.get("mode") === "email" ? "email" : "phone",
  );
  const [step, setStep] = useState<"contact" | "password" | "code">("contact");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const { busy, error, run, setError } = useAction();
  const resend = useResend();

  function enter(token: string) {
    setToken(token);
    router.push(pageAfterLogin(params.get("suite")));
  }

  function sendCode(channel?: "whatsapp" | "sms") {
    run(async () => {
      await authApi.codeStart(contact.value, channel);
      resend.markSent();
      setCode("");
      setStep("code");
    });
  }

  function withPassword(e: FormEvent) {
    e.preventDefault();
    run(
      async () =>
        enter((await authApi.login(contact.value, password)).accessToken),
      (err) => {
        // Accounts from the code-only login set their password first.
        if (err.code !== "PASSWORD_NOT_SET") return false;
        router.push(
          `/mot-de-passe-oublie?premier=1&identifiant=${encodeURIComponent(contact.value)}`,
        );
        return true;
      },
    );
  }

  function withCode(e: FormEvent) {
    e.preventDefault();
    run(
      async () =>
        enter((await authApi.codeLogin(contact.value, code)).accessToken),
      (err) => {
        // The team signs in with a password only.
        if (err.code === "PASSWORD_LOGIN_REQUIRED") setStep("password");
        return false;
      },
    );
  }

  if (step === "code") {
    return (
      <AuthScreen
        title="Entre le code reçu"
        promise={PROMISE}
        onBack={() => {
          setError(null);
          setStep("contact");
        }}
        hint={
          <>
            Si un compte existe, le code est envoyé à{" "}
            <b>{showContact(contact.value)}</b>.
          </>
        }
      >
        <form className="stack" onSubmit={withCode}>
          <CodeField
            value={code}
            onChange={setCode}
            waitMs={resend.waitMs}
            busy={busy}
            onResend={() => sendCode()}
            other={
              contact.kind === "phone" && (
                <button
                  type="button"
                  className="link"
                  disabled={busy}
                  onClick={() => sendCode("sms")}
                >
                  Le recevoir par SMS
                </button>
              )
            }
          />
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button disabled={busy || code.length < 6}>Continuer</button>
        </form>
        <div className="auth-links">
          <button
            type="button"
            className="link"
            onClick={() => {
              setError(null);
              setStep("password");
            }}
          >
            Utiliser mon mot de passe
          </button>
          <Link href="/inscription">Créer un compte</Link>
        </div>
      </AuthScreen>
    );
  }

  const byPassword = step === "password";
  return (
    <AuthScreen title="Se connecter" promise={PROMISE}>
      <form
        className="stack"
        onSubmit={
          byPassword
            ? withPassword
            : (e) => {
                e.preventDefault();
                sendCode();
              }
        }
      >
        <ContactField contact={contact} />
        {byPassword && (
          <PasswordInput
            label="Mot de passe"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
          />
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {byPassword ? (
          <>
            <button disabled={busy || !contact.ready || !password}>
              Se connecter
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => setStep("contact")}
            >
              Recevoir plutôt un code
            </button>
          </>
        ) : (
          <>
            <button disabled={busy || !contact.ready}>
              {contact.kind === "phone" ? (
                <>
                  <Icon name="chat" />
                  Recevoir un code sur WhatsApp
                </>
              ) : (
                "Recevoir un code par e-mail"
              )}
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => setStep("password")}
            >
              Utiliser mon mot de passe
            </button>
          </>
        )}
      </form>
      <div className="auth-links">
        <Link href="/mot-de-passe-oublie">Mot de passe oublié</Link>
        <Link href="/inscription">Créer un compte</Link>
      </div>
    </AuthScreen>
  );
}
