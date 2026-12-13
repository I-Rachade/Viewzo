"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { authApi, GoogleSignup, setToken } from "@/lib/api";

// Google Identity Services, loaded only on the sign-in pages.
const SCRIPT = "https://accounts.google.com/gsi/client";

interface Gis {
  accounts: {
    id: {
      initialize(options: {
        client_id: string;
        callback: (response: { credential: string }) => void;
        ux_mode?: "popup";
        context?: "signin" | "signup" | "use";
      }): void;
      renderButton(parent: HTMLElement, options: Record<string, unknown>): void;
    };
  };
}

let loading: Promise<Gis> | null = null;

function loadGis() {
  loading ??= new Promise<Gis>((resolve, reject) => {
    const tag = document.createElement("script");
    tag.src = SCRIPT;
    tag.async = true;
    tag.onload = () => {
      const gis = (window as unknown as { google?: Gis }).google;
      if (gis) resolve(gis);
      else reject(new Error("Google indisponible"));
    };
    tag.onerror = () => {
      loading = null;
      reject(new Error("Google indisponible"));
    };
    document.head.appendChild(tag);
  });
  return loading;
}

let clientId: Promise<string | null> | null = null;

/** Key for handing a Google sign-up from the login page to /inscription. */
export const GOOGLE_SIGNUP_KEY = "viewzo.googleSignup";

/**
 * "ou" and Google's own "Continuer avec Google" button. A known address is
 * signed in at once; a new one goes to onSignup for the profile and country.
 * Shows nothing while Google sign-in is not set up on the API.
 */
export function GoogleButton({
  onSignup,
}: {
  onSignup: (signup: GoogleSignup) => void;
}) {
  const router = useRouter();
  const slot = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handler = useRef(onSignup);
  useEffect(() => {
    handler.current = onSignup;
  }, [onSignup]);

  useEffect(() => {
    let live = true;
    clientId ??= authApi
      .googleConfig()
      .then((c) => c.webClientId)
      .catch(() => {
        clientId = null;
        return null;
      });
    clientId.then(async (id) => {
      if (!id || !live) return;
      setReady(true);
      try {
        const gis = await loadGis();
        if (!live || !slot.current) return;
        gis.accounts.id.initialize({
          client_id: id,
          ux_mode: "popup",
          context: "use",
          callback: async ({ credential }) => {
            setError(null);
            try {
              const res = await authApi.google(credential);
              if ("signup" in res) {
                handler.current(res.signup);
                return;
              }
              setToken(res.accessToken);
              router.push(res.user.phoneRequired ? "/telephone" : "/dashboard");
            } catch (e) {
              setError((e as Error).message);
            }
          },
        });
        const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
        gis.accounts.id.renderButton(slot.current, {
          type: "standard",
          theme: dark ? "filled_black" : "outline",
          size: "large",
          shape: "pill",
          text: "continue_with",
          logo_alignment: "center",
          locale: "fr",
          width: Math.min(400, slot.current.clientWidth || 320),
        });
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    });
    return () => {
      live = false;
    };
  }, [router]);

  if (!ready) return null;
  return (
    <>
      <div className="or-sep">
        <span>ou</span>
      </div>
      <div className="google-slot" ref={slot} />
      {error && <p className="error">{error}</p>}
    </>
  );
}
