"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  BRAND_ACCOUNT_LABELS,
  BrandMission,
  brandMissionsApi,
  BrandAccount,
} from "@/lib/brand-missions";
import { formatFcfa, plural } from "@/lib/format";
import { LoadingCard } from "../loading-card";
import { useRequireUser } from "../_shell/session";
import { useAsk } from "../_ui/ask";
import { PageHead } from "../_ui/page-head";
import { Empty, Row } from "../_ui/parts";
import { isOff, OFF, toneOf, where } from "./parts";

// "Comptes marque": the accounts the creator holds, then the missions open
// near them, with the pay shown before accepting (steps 51 to 54).
export default function BrandMissionsPage() {
  const user = useRequireUser();
  const router = useRouter();
  const [data, setData] = useState<{
    missions: BrandMission[];
    mine: BrandAccount[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const { ask, dialog } = useAsk();

  const load = useCallback(
    () =>
      brandMissionsApi
        .home()
        .then(setData, (e) => setError(isOff(e) ? OFF : (e as Error).message)),
    [],
  );
  useEffect(() => {
    if (user) load();
  }, [user, load]);

  async function accept(m: BrandMission) {
    const yes = await ask({
      title: `Accepter la mission ${m.brandName} ?`,
      text: `Tu gagnes ${formatFcfa(m.pay.creation)} quand le compte est validé, puis ${formatFcfa(m.pay.warmupDay)} par jour d’échauffement, soit ${formatFcfa(m.pay.total)}. Ce montant est garanti dès maintenant.`,
      action: "Accepter",
    });
    if (!yes) return;
    setBusy(m.id);
    setError(null);
    try {
      const account = await brandMissionsApi.accept(m.id);
      router.push(`/comptes-marque/${account.id}`);
    } catch (e) {
      setError((e as Error).message);
      load();
    } finally {
      setBusy(null);
    }
  }

  if (!user || (!data && !error)) return <LoadingCard />;
  return (
    <div className="page">
      {dialog}
      <PageHead
        title="Comptes marque"
        hint="Tiens le compte d’une marque près de chez toi, payé dès la création."
      />
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      {data && data.mine.length > 0 && (
        <section className="panel">
          <h2>Mes comptes marque</h2>
          <ul className="list">
            {data.mine.map((a) => (
              <Row
                key={a.id}
                icon="shield"
                tone={toneOf(a.status)}
                title={a.brandName}
                detail={`${where(a.network, a.city)} · ${BRAND_ACCOUNT_LABELS[a.status] ?? a.status}${
                  a.warmup && !a.warmup.finished
                    ? ` · jour ${a.warmup.currentDay} sur ${a.warmup.totalDays}`
                    : ""
                }`}
              >
                <Link
                  className="button small secondary"
                  href={`/comptes-marque/${a.id}`}
                >
                  Ouvrir
                </Link>
              </Row>
            ))}
          </ul>
        </section>
      )}
      {data && (
        <section className="panel">
          <h2>Missions ouvertes</h2>
          {data.missions.length === 0 ? (
            <Empty icon="shop" title="Aucune mission pour l’instant">
              <p>
                On te prévient dès qu’une marque cherche quelqu’un près de chez
                toi.
              </p>
            </Empty>
          ) : (
            <ul className="list">
              {data.missions.map((m) => (
                <Row
                  key={m.id}
                  icon="megaphone"
                  tone={m.reasons.length ? "neutral" : "accent"}
                  title={`${m.brandName} · ${formatFcfa(m.pay.total)}`}
                  detail={
                    <>
                      {where(m.network, m.city)} · {formatFcfa(m.pay.creation)}{" "}
                      à la création + {formatFcfa(m.pay.warmupDay)} ×{" "}
                      {m.pay.warmupDays} jours d’échauffement ·{" "}
                      {plural(
                        m.placesLeft,
                        "place restante",
                        "places restantes",
                      )}
                      {m.mode === "INVITE" &&
                        " · la marque t’invite sur son compte"}
                      {m.reasons.length > 0 && (
                        <span
                          className="note pending"
                          style={{ display: "block", marginTop: 8 }}
                        >
                          {m.reasons.join(" ")}
                        </span>
                      )}
                    </>
                  }
                >
                  {m.reasons.length === 0 && (
                    <button
                      type="button"
                      className="small"
                      disabled={!!busy || m.placesLeft === 0}
                      onClick={() => accept(m)}
                    >
                      {busy === m.id ? "…" : "Accepter"}
                    </button>
                  )}
                </Row>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
