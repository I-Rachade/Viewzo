"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  NotificationGroup,
  notificationsApi,
  NotificationSettings,
  NotificationView,
} from "@/lib/api";
import {
  daysFromToday,
  hour,
  nearDay,
  plural,
} from "@/lib/format";
import { IconName } from "../_shell/icons";
import { webLink } from "../_shell/links";
import { useRequireUser, useSession } from "../_shell/session";
import { PageHead } from "../_ui/page-head";
import { Empty, Row, Tone } from "../_ui/parts";
import { Switch } from "../_ui/switch";
import { TodoRow } from "../_ui/todo-row";
import { LoadingCard } from "../loading-card";
import {
  disablePush,
  enablePush,
  pushState,
  PushState,
  pushTurnedOff,
} from "@/lib/push";

const NEWS_LOOK: Record<string, [IconName, Tone]> = {
  NEW_TASK: ["megaphone", "accent"],
  PROOF_REMINDER: ["photo", "pending"],
  POST_VALIDATED: ["check", "paid"],
  POST_NEEDS_FIX: ["photo", "refused"],
  POST_REJECTED: ["alert", "refused"],
  WITHDRAWAL_UPDATED: ["card", "paid"],
  ACCOUNT_REVIEWED: ["at", "accent"],
  IDENTITY_REVIEWED: ["shield", "accent"],
  CAMPAIGN_COMPLETED: ["chart", "paid"],
  LIVE_UPDATED: ["live", "accent"],
  LIVE_REMINDER: ["live", "pending"],
  MARKET_DELIVERY: ["truck", "accent"],
  BRAND_UPDATE: ["users", "accent"],
  TEAM_MESSAGE: ["chat", "accent"],
  SHOP_QUESTION: ["shop", "pending"],
  OPS_ALERT: ["alert", "refused"],
};

function groupOf(n: NotificationView) {
  const ago = -daysFromToday(n.createdAt);
  return ago <= 0 ? "Aujourd’hui" : ago < 7 ? "Cette semaine" : "Plus ancien";
}

const when = (iso: string) =>
  daysFromToday(iso) === 0 ? hour(iso) : nearDay(iso);

export default function NotificationsPage() {
  const user = useRequireUser();
  const { todo, todoReady, mode, refreshUnread } = useSession();
  const [items, setItems] = useState<NotificationView[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    refreshUnread();
    notificationsApi.list().then(
      (list) => setItems(list.items),
      (e) => setError((e as Error).message),
    );
  }, [user, refreshUnread]);

  async function markRead(ids?: string[]) {
    const now = new Date().toISOString();
    setItems(
      (all) =>
        all?.map((n) =>
          !n.readAt && (!ids || ids.includes(n.id)) ? { ...n, readAt: now } : n,
        ) ?? null,
    );
    try {
      await notificationsApi.read(ids);
      refreshUnread();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!items || !todoReady) {
    return error ? <p className="error">{error}</p> : <LoadingCard />;
  }

  // Their side of Viewzo first, the other one after it.
  const waiting = [...todo].sort(
    (a, b) => Number(b.side === mode) - Number(a.side === mode),
  );
  const groups = new Map<string, NotificationView[]>();
  for (const n of items) {
    groups.set(groupOf(n), [...(groups.get(groupOf(n)) ?? []), n]);
  }
  return (
    <div className="page">
      <PageHead
        title="Notifications"
        hint={
          waiting.length ? `${plural(waiting.length, "action")} à faire` : "Rien à faire pour l’instant"
        }
      >
        {items.some((n) => !n.readAt) && (
          <button
            type="button"
            className="secondary small"
            onClick={() => markRead()}
          >
            Tout marquer comme lu
          </button>
        )}
      </PageHead>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="split">
        <div className="col">
          {waiting.length > 0 && (
            <section className="panel">
              <h2>À faire</h2>
              <ul className="list">
                {waiting.map((t) => (
                  <TodoRow key={t.id} todo={t} />
                ))}
              </ul>
            </section>
          )}
          <section className="panel">
            <h2>Pour info</h2>
            {items.length === 0 && (
              <Empty icon="bell" title="Rien de nouveau">
                <p>
                  Les nouvelles tâches, les validations et tes retraits
                  s’affichent ici.
                </p>
              </Empty>
            )}
            {[...groups].map(([name, list]) => (
              <div key={name}>
                <p className="group-title">{name}</p>
                <ul className="list">
                  {list.map((n) => {
                    const [icon, tone] = NEWS_LOOK[n.type] ?? ["bell", "accent"];
                    const href = webLink(n.link);
                    return (
                      <Row
                        key={n.id}
                        icon={icon}
                        tone={tone}
                        unread={!n.readAt}
                        title={n.title}
                        detail={`${n.body} · ${when(n.createdAt)}`}
                      >
                        {href && (
                          <Link
                            className="button secondary small"
                            href={href}
                            aria-label={`Voir : ${n.title}`}
                            onClick={() => {
                              if (!n.readAt) void markRead([n.id]);
                            }}
                          >
                            Voir
                          </Link>
                        )}
                      </Row>
                    );
                  })}
                </ul>
              </div>
            ))}
          </section>
        </div>
        <Settings />
      </div>
    </div>
  );
}

const GROUPS: [NotificationGroup, string][] = [
  ["ACTIONS", "Actions à faire"],
  ["MONEY", "Argent"],
  ["TASKS", "Nouvelles tâches"],
  ["LIVES", "Lives"],
];

/** Which news arrive in Viewzo and which ones by e-mail too. */
function Settings() {
  const [saved, setSaved] = useState<NotificationSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    notificationsApi.settings().then(setSaved, () => {});
  }, []);

  if (!saved) return null;

  async function change(
    group: NotificationGroup,
    channel: "app" | "email",
    on: boolean,
  ) {
    const before = saved!;
    setError(null);
    // At once on the screen, back if it could not be saved.
    setSaved({
      ...before,
      settings: {
        ...before.settings,
        [group]: { ...before.settings[group], [channel]: on },
      },
    });
    try {
      setSaved(await notificationsApi.setChannel({ group, [channel]: on }));
    } catch (e) {
      setSaved(before);
      setError((e as Error).message);
    }
  }

  return (
    <section className="panel">
      <h2>Ce que je reçois</h2>
      <table className="settings">
        <thead>
          <tr>
            <th scope="col">
              <span className="sr-only">Sujet</span>
            </th>
            <th scope="col">App</th>
            <th scope="col">E-mail</th>
          </tr>
        </thead>
        <tbody>
          {GROUPS.map(([group, name]) => (
            <tr key={group}>
              <th scope="row">{name}</th>
              <td>
                <Switch
                  label={`${name}, dans Viewzo`}
                  checked={saved.settings[group].app}
                  onChange={(on) => change(group, "app", on)}
                />
              </td>
              <td>
                <Switch
                  label={`${name}, par e-mail`}
                  checked={saved.emailReady && saved.settings[group].email}
                  disabled={!saved.emailReady}
                  onChange={(on) => change(group, "email", on)}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!saved.emailReady && (
        <p className="hint">
          Pour recevoir des e-mails, <Link href="/profil">confirme ton adresse</Link>{" "}
          dans ton profil.
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p className="hint">Tes choix sont enregistrés tout de suite.</p>
      <BrowserPush />
    </section>
  );
}

/** The "App" column, also as notifications of this browser. */
function BrowserPush() {
  const [state, setState] = useState<PushState | null>(null);
  const [off, setOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Only known in the browser, after the first paint.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState(pushState());
    setOff(pushTurnedOff());
  }, []);

  if (state === null) return null;
  const on = state === "granted" && !off;

  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      if (on) {
        await disablePush();
        setOff(true);
      } else {
        const next = await enablePush();
        setState(next);
        if (next === "granted") setOff(false);
      }
    } catch {
      setError("Impossible pour l’instant. Réessaie dans un moment.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="browser-push">
      <h3>Sur cet appareil</h3>
      {state === "unsupported" ? (
        <p className="hint">
          Ce navigateur ne reçoit pas les notifications. Sur iPhone, ajoute
          d’abord Viewzo à l’écran d’accueil depuis Safari.
        </p>
      ) : state === "denied" ? (
        <p className="hint">
          Les notifications de Viewzo sont bloquées dans ce navigateur.
          Autorise-les dans les réglages du site (le cadenas à côté de
          l’adresse).
        </p>
      ) : (
        <>
          <p className="hint">
            {on
              ? "Tu reçois les notifications de la colonne App même quand Viewzo est fermé."
              : "Reçois les notifications de la colonne App même quand Viewzo est fermé."}
          </p>
          <button
            type="button"
            className={on ? "secondary small" : "small"}
            disabled={busy}
            onClick={toggle}
          >
            {on ? "Désactiver sur cet appareil" : "Activer les notifications"}
          </button>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
