"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ReactNode, useState } from "react";
import {
  ACCOUNT_STATUS_LABELS,
  AccountStatus,
  accountsApi,
  MyAccount,
  NETWORK_LABELS,
  SocialNetwork,
} from "@/lib/api";
import { accountName } from "@/lib/creator";
import { count, day, plural, stop } from "@/lib/format";
import { showNumber } from "../_auth/phone-field";
import { AddAccountForm } from "../_creator/add-account";
import { useWork } from "../_creator/use-creator";
import { useSession } from "../_shell/session";
import { CopyBox } from "../_ui/copy";
import { Menu } from "../_ui/menu";
import { Modal } from "../_ui/modal";
import { PageHead } from "../_ui/page-head";
import { Badge, Empty } from "../_ui/parts";
import { NETWORK_ICONS } from "../_ui/task";
import { LoadingCard } from "../loading-card";
import { Toast } from "../toast";
import { Icon } from "../_shell/icons";

const NETWORKS = Object.keys(NETWORK_LABELS) as SocialNetwork[];

const TONES: Record<AccountStatus, string> = {
  PENDING: "",
  ELIGIBLE: "paid",
  NEEDS_FIX: "refused",
  NOT_ELIGIBLE: "neutral",
  SUSPENDED: "refused",
};
const PILLS: Record<AccountStatus, string> = {
  ...ACCOUNT_STATUS_LABELS,
  ELIGIBLE: "Prêt",
};

const waits = (a: MyAccount) =>
  a.status === "NOT_ELIGIBLE" &&
  !!a.retryAfter &&
  new Date(a.retryAfter) > new Date();
const canResubmit = (a: MyAccount) =>
  a.status === "NEEDS_FIX" || (a.status === "NOT_ELIGIBLE" && !waits(a));
const canRemove = (a: MyAccount) => a.status !== "SUSPENDED" && !waits(a);

const handle = (a: MyAccount) =>
  a.network === "WHATSAPP_STATUS"
    ? showNumber(a.handle)
    : `@${a.handle.replace(/^@/, "")}`;

function audience(a: MyAccount) {
  const statut = a.network === "WHATSAPP_STATUS";
  const n = (statut ? a.avgStatusViews : a.followers) ?? a.declaredFollowers;
  if (n === null) return null;
  return `${count(n)} ${statut ? "vues par statut" : "abonnés"}`;
}

/** "1 à corriger, 1 en vérification, 2 prêts" */
function summary(items: MyAccount[]) {
  const n = (s: AccountStatus) => items.filter((a) => a.status === s).length;
  const ready = n("ELIGIBLE");
  return [
    n("NEEDS_FIX") && `${n("NEEDS_FIX")} à corriger`,
    n("PENDING") && `${n("PENDING")} en vérification`,
    ready && `${ready} prêt${ready > 1 ? "s" : ""}`,
  ]
    .filter(Boolean)
    .join(", ");
}

// "Mes comptes": the account to correct first, with how to do it.
export default function AccountsPage() {
  const router = useRouter();
  const adding = useSearchParams().get("ajouter");
  const { refreshUnread } = useSession();
  const { user, work, error, reload } = useWork();
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<MyAccount | null>(null);
  // Accounts being checked whose code is shown again.
  const [shown, setShown] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setFailed(null);
    try {
      await action();
      setToast(done);
      refreshUnread();
      await reload();
      return true;
    } catch (e) {
      setFailed((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!work) return error ? <p className="error">{error}</p> : <LoadingCard />;

  const items = work.accounts;
  const taken = new Set(items.map((a) => a.network));
  const free = NETWORKS.filter((n) => !taken.has(n));
  const close = () => router.replace("/comptes", { scroll: false });
  const add = () => router.replace("/comptes?ajouter=1", { scroll: false });
  const withSteps = items.filter(
    (a) => a.verification && (a.status === "NEEDS_FIX" || a.id === shown),
  );
  const others = items.filter((a) => !withSteps.includes(a));
  const resubmit = (a: MyAccount) =>
    run(() => accountsApi.resubmit(a.id), "C’est noté, l’équipe vérifie.");

  return (
    <div className="page">
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
      <PageHead title="Mes comptes" hint={summary(items) || undefined}>
        <Link className="button secondary small" href="/competences">
          Mes compétences
        </Link>
        {free.length > 0 && items.length > 0 && (
          <button className="small" onClick={add}>
            <Icon name="plus" size={18} />
            Ajouter un compte
          </button>
        )}
      </PageHead>
      {failed && !adding && <p className="error" role="alert">{failed}</p>}

      {items.length === 0 && (
        <section className="panel">
          <Empty icon="at" title="Ajoute ton premier compte">
            <p>
              TikTok, Instagram, WhatsApp… Un seul suffit pour commencer.
              L’équipe le vérifie sous 48 heures.
            </p>
            <button onClick={add}>Ajouter un compte</button>
          </Empty>
        </section>
      )}

      {withSteps.map((a) => (
        <section
          key={a.id}
          className={`panel${a.status === "NEEDS_FIX" ? " alert" : ""}`}
        >
          <div className="panel-head">
            <h2>
              {accountName(a.network)} · {handle(a)}
            </h2>
            <span className="head-end">
              <span className={`pill ${TONES[a.status]}`}>{PILLS[a.status]}</span>
              {canRemove(a) && (
                <Menu label={`Actions pour ${handle(a)}`}>
                  <button onClick={() => setLeaving(a)}>Retirer ce compte</button>
                </Menu>
              )}
            </span>
          </div>
          <p>
            {a.statusReason ??
              (a.reviewDueAt
                ? `Réponse au plus tard le ${day(a.reviewDueAt)}`
                : "")}
          </p>
          <Proof account={a}>
            {a.status === "NEEDS_FIX" ? (
              <button disabled={busy} onClick={() => resubmit(a)}>
                C’est fait, vérifiez
              </button>
            ) : (
              <button className="secondary" onClick={() => setShown(null)}>
                C’est fait
              </button>
            )}
          </Proof>
        </section>
      ))}

      {others.map((a) => {
        const open = work.tasks.filter(
          (t) => !t.locked && t.network === a.network,
        ).length;
        return (
          <section key={a.id} className="panel account-line">
            <Badge icon={NETWORK_ICONS[a.network] ?? "at"} />
            <div>
              <h2>{NETWORK_LABELS[a.network]}</h2>
              <p>{[handle(a), audience(a)].filter(Boolean).join(" · ")}</p>
            </div>
            <div className="account-said">
              {a.status === "ELIGIBLE" ? (
                open ? (
                  <p>
                    <span className="money">
                      {plural(open, "tâche ouverte", "tâches ouvertes")}
                    </span>{" "}
                    pour ce compte
                  </p>
                ) : (
                  <p>Aucune tâche aujourd’hui</p>
                )
              ) : a.status === "PENDING" ? (
                <p>
                  {a.reviewDueAt && new Date(a.reviewDueAt) > new Date()
                    ? `Réponse au plus tard le ${day(a.reviewDueAt)}`
                    : "L’équipe le regarde"}
                </p>
              ) : (
                <p>
                  {a.statusReason}
                  {waits(a) && ` Nouvel essai le ${stop(day(a.retryAfter!))}`}
                </p>
              )}
            </div>
            <div className="account-act">
              {a.status === "ELIGIBLE" && open > 0 && (
                <Link
                  className="button secondary small"
                  href={`/taches?reseau=${a.network}`}
                >
                  Voir
                </Link>
              )}
              {a.status === "PENDING" && a.verification && (
                <button className="secondary small" onClick={() => setShown(a.id)}>
                  Voir le code
                </button>
              )}
              {canResubmit(a) && (
                <button
                  className="secondary small"
                  disabled={busy}
                  onClick={() => resubmit(a)}
                >
                  Revérifier
                </button>
              )}
            </div>
            <div className="head-end">
              <span className={`pill ${TONES[a.status]}`}>{PILLS[a.status]}</span>
              {canRemove(a) && (
                <Menu label={`Actions pour ${handle(a)}`}>
                  <button onClick={() => setLeaving(a)}>Retirer ce compte</button>
                </Menu>
              )}
            </div>
          </section>
        );
      })}

      {adding && free.length > 0 && (
        <Modal title="Ajouter un compte" onClose={close}>
          <AddAccountForm
            networks={free}
            first={free.find((n) => n === adding) ?? free[0]}
            phone={user?.phone ?? ""}
            busy={busy}
            error={failed}
            onSubmit={async (input) => {
              let id: string | null = null;
              const ok = await run(async () => {
                id = (await accountsApi.add(input)).id;
              }, "Compte ajouté. Il reste à prouver qu’il est à toi.");
              if (!ok) return;
              // The proof to give stands open right away.
              setShown(id);
              close();
            }}
          />
        </Modal>
      )}

      {leaving && (
        <Modal
          title={`Retirer ${accountName(leaving.network)} ?`}
          onClose={() => setLeaving(null)}
        >
          <p>
            Tu ne recevras plus de tâches pour {handle(leaving)}. Tes gains
            restent à toi.
          </p>
          <div className="modal-actions">
            <button className="secondary" onClick={() => setLeaving(null)}>
              Garder
            </button>
            <button
              className="danger"
              disabled={busy}
              onClick={async () => {
                const id = leaving.id;
                setLeaving(null);
                await run(() => accountsApi.remove(id), "Compte retiré.");
              }}
            >
              Retirer
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** Three steps to prove that the account is the person's own. */
function Proof({
  account: a,
  children,
}: {
  account: MyAccount;
  children: ReactNode;
}) {
  const v = a.verification!;
  if (v.kind === "WHATSAPP") {
    return (
      <ol className="proof">
        <li>
          <h3>Enregistre notre numéro</h3>
          <p>Dans tes contacts, sous le nom Viewzo.</p>
          {v.contactNumber && <CopyBox text={v.contactNumber} />}
        </li>
        <li>
          <h3>Envoie ton code</h3>
          <p>Le message est déjà écrit : {v.code}.</p>
          {v.whatsappLink && (
            <a
              className="button secondary"
              href={v.whatsappLink}
              target="_blank"
              rel="noreferrer"
            >
              Ouvrir WhatsApp
            </a>
          )}
        </li>
        <li>
          <h3>Attends la réponse</h3>
          <p>L’équipe t’enregistre pour voir tes statuts, sous 48 heures.</p>
          {children}
        </li>
      </ol>
    );
  }
  return (
    <ol className="proof">
      <li>
        <h3>Copie ton code</h3>
        <p>Il prouve que le compte est à toi.</p>
        <CopyBox text={v.code} />
      </li>
      <li>
        <h3>Colle-le dans ta bio</h3>
        <p>Profil › Modifier › Bio, puis enregistre.</p>
        <div className="bio" aria-hidden="true">
          <strong>{handle(a)}</strong>
          <span>Ta bio actuelle</span>
          <b>{v.code}</b>
        </div>
      </li>
      <li>
        <h3>Garde-le jusqu’à la réponse</h3>
        <p>L’équipe répond sous 48 heures. Ensuite, tu peux l’enlever.</p>
        {children}
      </li>
    </ol>
  );
}
