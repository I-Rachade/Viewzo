import Link from "next/link";
import { ReactNode } from "react";
import { Icon, IconName } from "../_shell/icons";

export type Tone = "accent" | "paid" | "pending" | "refused" | "neutral";

/** The tinted square in front of a line. */
export function Badge({ icon, tone = "accent" }: { icon: IconName; tone?: Tone }) {
  return (
    <span className={`ic ${tone}`}>
      <Icon name={icon} size={19} />
    </span>
  );
}

/** A line of a list: icon, title, detail, and an action on the right. */
export function Row({
  icon,
  tone,
  title,
  detail,
  children,
  unread,
}: {
  icon?: IconName;
  tone?: Tone;
  title: ReactNode;
  detail?: ReactNode;
  children?: ReactNode;
  unread?: boolean;
}) {
  return (
    <li className={`list-row${unread ? " unread" : ""}`}>
      {icon && <Badge icon={icon} tone={tone} />}
      <div className="list-text">
        <strong>{title}</strong>
        {detail && <span>{detail}</span>}
      </div>
      {children}
    </li>
  );
}

/** Nothing to show yet: what will be here and what to do about it. */
export function Empty({
  icon,
  title,
  children,
}: {
  icon: IconName;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <Badge icon={icon} />
      <strong>{title}</strong>
      {children}
    </div>
  );
}

/** A number of a page's top row. */
export function Kpi({
  label,
  value,
  hint,
  dark,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  dark?: boolean;
}) {
  return (
    <div className={`panel kpi${dark ? " dark" : ""}`}>
      <span>{label}</span>
      <strong>{value}</strong>
      {hint && <small>{hint}</small>}
    </div>
  );
}

/** Where something stands: done steps, the current one, those to come. */
export function Timeline({
  steps,
}: {
  steps: { label: ReactNode; hint?: ReactNode; state: "done" | "now" | "next" }[];
}) {
  return (
    <ol className="track">
      {steps.map((s, i) => (
        <li key={i} className={s.state} aria-current={s.state === "now" ? "step" : undefined}>
          <i aria-hidden="true">{s.state === "done" ? "✓" : i + 1}</i>
          <div>
            <strong>{s.label}</strong>
            {s.hint && <span>{s.hint}</span>}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function LinkButton({
  href,
  children,
  secondary,
}: {
  href: string;
  children: ReactNode;
  secondary?: boolean;
}) {
  return (
    <Link className={`button small${secondary ? " secondary" : ""}`} href={href}>
      {children}
    </Link>
  );
}
