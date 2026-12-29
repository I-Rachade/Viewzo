"use client";

import { useRouter } from "next/navigation";
import { FormEvent, ReactNode, useState } from "react";
import { JournalGroup } from "@/lib/api";
import { count, plural } from "@/lib/format";
import { Icon, IconName } from "../../_shell/icons";
import { Empty, Tone } from "../../_ui/parts";

/** Finds a person, an account or a campaign, from any page. */
export function StaffSearch({
  placeholder = "Un nom, un numéro, un code VZ…",
}: {
  placeholder?: string;
}) {
  const router = useRouter();
  const [q, setQ] = useState("");
  function go(e: FormEvent) {
    e.preventDefault();
    if (q.trim()) {
      router.push(`/staff/utilisateurs?q=${encodeURIComponent(q.trim())}`);
    }
  }
  return (
    <form className="search-box slim" role="search" onSubmit={go}>
      <Icon name="search" size={18} />
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={placeholder}
        aria-label="Chercher une personne, un compte ou une campagne"
      />
    </form>
  );
}

const HOUR = 3_600_000;

/** Hours since something came in. */
export const hoursSince = (at: string | null, now = Date.now()) =>
  at ? (now - new Date(at).getTime()) / HOUR : 0;

/** "moins d’1 h", "5 h", "2 jours". */
export function waited(at: string | null) {
  const h = hoursSince(at);
  return h < 1
    ? "moins d’1 h"
    : h < 24
      ? `${Math.floor(h)} h`
      : plural(Math.floor(h / 24), "jour");
}

/** Where a wait stands against what Viewzo promises. */
export function delayOf(
  at: string | null,
  promised = 48,
): { label: string; tone: Tone } {
  const h = hoursSince(at);
  return h >= promised
    ? { label: "En retard", tone: "refused" }
    : h >= promised * 0.75
      ? { label: "Limite proche", tone: "pending" }
      : { label: "Dans les temps", tone: "paid" };
}

/** How long it waited, in the colour of the delay. */
export function Waiting({ at, promised }: { at: string; promised?: number }) {
  const { tone } = delayOf(at, promised);
  return (
    <span className={`pill ${tone === "paid" ? "neutral" : tone}`}>
      {waited(at)}
    </span>
  );
}

export function Initials({ name }: { name: string }) {
  const words = name.replace(/^[+@]/, "").trim().split(/\s+/);
  const text =
    words.length > 1
      ? words[0].slice(0, 1) + words[1].slice(0, 1)
      : words[0].slice(0, 2);
  return (
    <span className="avatar" aria-hidden="true">
      {text.toUpperCase()}
    </span>
  );
}

/** Fraud score, from 0 to 100. */
export function RiskPill({ score }: { score: number }) {
  const [word, tone] =
    score >= 50
      ? ["élevé", "refused"]
      : score >= 30
        ? ["moyen", "pending"]
        : ["faible", "paid"];
  return (
    <span className={`pill ${tone}`}>
      {score} · {word}
    </span>
  );
}

/** What is known, one line each. Lines without a value are left out. */
export function Facts({ lines }: { lines: [string, ReactNode][] }) {
  return (
    <dl className="facts">
      {lines
        .filter(([, v]) => v !== null && v !== undefined && v !== "" && v !== false)
        .map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
    </dl>
  );
}

/** Something the member looked at and found right. */
export function Tick({
  children,
  checked,
  onChange,
}: {
  children: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="tick">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{children}</span>
    </label>
  );
}

/** A check Viewzo made itself. */
export function Passed({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li className={ok ? "ok" : "not-ok"}>
      <Icon name={ok ? "check" : "close"} size={17} />
      <span>
        {children}
        <span className="sr-only">{ok ? " : oui" : " : non"}</span>
      </span>
    </li>
  );
}

interface Line {
  id: string;
  title: ReactNode;
  detail?: ReactNode;
  badge?: ReactNode;
}

/**
 * A queue on the left, one file on the right. Once a file is dealt with it
 * leaves the list and the next one opens. On a phone, one or the other.
 */
export function Desk<T>({
  items,
  line,
  children,
  empty,
  label,
}: {
  items: T[] | null;
  line: (item: T) => Line;
  children: (item: T) => ReactNode;
  empty: { icon: IconName; title: string; text?: string };
  label: string;
}) {
  // The place in the list outlives the file: that is where the next one is.
  const [open, setOpen] = useState<{ id: string; index: number } | null>(null);
  if (!items) return <div className="skeleton" />;
  if (!items.length) {
    return (
      <section className="panel">
        <Empty icon={empty.icon} title={empty.title}>
          {empty.text && <p>{empty.text}</p>}
        </Empty>
      </section>
    );
  }
  const lines = items.map(line);
  const found = open ? lines.findIndex((l) => l.id === open.id) : 0;
  const index =
    found >= 0 ? found : Math.min(open?.index ?? 0, items.length - 1);
  const current = lines[index];
  return (
    <div className={`desk${open ? " open" : ""}`}>
      <nav className="panel desk-list" aria-label={label}>
        {lines.map((l, i) => (
          <button
            key={l.id}
            type="button"
            aria-current={l.id === current.id ? "true" : undefined}
            onClick={() => setOpen({ id: l.id, index: i })}
          >
            <span>
              <strong>{l.title}</strong>
              {l.detail && <small>{l.detail}</small>}
            </span>
            {l.badge}
          </button>
        ))}
      </nav>
      <div className="desk-file">
        <button
          type="button"
          className="link desk-back"
          onClick={() => setOpen(null)}
        >
          <Icon name="back" size={18} />
          Toute la liste ({count(items.length)})
        </button>
        <div key={current.id}>{children(items[index])}</div>
      </div>
    </div>
  );
}

/** One of the last decisions, or one line of a history. */
export const TONES: Record<"good" | "bad" | "wait" | "neutral", Tone> = {
  good: "paid",
  bad: "refused",
  wait: "pending",
  neutral: "accent",
};

export const GROUP_ICONS: Record<JournalGroup, IconName> = {
  MONEY: "card",
  POSTS: "list",
  CAMPAIGNS: "megaphone",
  PEOPLE: "user",
  MARKET: "shop",
  SETTINGS: "toggle",
};
