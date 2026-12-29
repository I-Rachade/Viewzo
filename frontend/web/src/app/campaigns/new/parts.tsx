"use client";

import { ReactNode, useState } from "react";
import { formatFcfa, NETWORK_LABELS, Quote } from "@/lib/api";
import { TASK_LABELS } from "@/lib/creator";
import { Icon, IconName } from "../../_shell/icons";
import { Badge } from "../../_ui/parts";
import { NETWORK_ICONS } from "../../_ui/task";
import { Form, platformsOf, typedDay } from "./form";

/** One of a few big choices. */
export function Choice({
  icon,
  title,
  hint,
  chosen,
  onChoose,
}: {
  icon?: IconName;
  title: string;
  hint: string;
  chosen: boolean;
  onChoose: () => void;
}) {
  return (
    <button
      type="button"
      className="choice"
      aria-pressed={chosen}
      onClick={onChoose}
    >
      {icon && <Badge icon={icon} />}
      <strong>{title}</strong>
      <span>{hint}</span>
      {chosen && <Icon name="check" size={20} />}
    </button>
  );
}

/** Short instructions: usual ones to tick, and one's own. */
export function Chips({
  label,
  usual,
  value,
  onChange,
}: {
  label: string;
  usual: string[];
  value: string[];
  onChange: (value: string[]) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const all = [...usual, ...value.filter((v) => !usual.includes(v))];
  function add() {
    const text = typed?.trim();
    if (text && !value.includes(text)) onChange([...value, text]);
    setTyped(null);
  }
  return (
    <div>
      <p className="field-name">{label}</p>
      <div className="filters wrap" role="group" aria-label={label}>
        {all.map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={value.includes(v)}
            onClick={() =>
              onChange(
                value.includes(v) ? value.filter((x) => x !== v) : [...value, v],
              )
            }
          >
            {v}
          </button>
        ))}
        {typed === null ? (
          <button type="button" onClick={() => setTyped("")}>
            + Ajouter
          </button>
        ) : (
          <span className="link-line">
            <input
              autoFocus
              aria-label={`Ajouter : ${label}`}
              maxLength={100}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onBlur={add}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  add();
                }
                if (e.key === "Escape") setTyped(null);
              }}
            />
          </span>
        )}
      </div>
    </div>
  );
}

/** The task as creators will find it in their list. */
export function Preview({ form, quote }: { form: Form; quote: Quote | null }) {
  const picture = form.files.find((f) => f.kind === "IMAGE");
  const first = platformsOf(form)[0];
  const rate = quote?.allocation.find((a) => a.network === first?.network)
    ?.creatorRatePer1000;
  return (
    <section className="panel">
      <h2>Ce que verra le créateur</h2>
      <div className="preview">
        <div className="preview-picture">
          {picture ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={picture.url} alt="" />
          ) : (
            <Icon
              name={(first && NETWORK_ICONS[first.network]) ?? "photo"}
              size={34}
            />
          )}
        </div>
        <h3>{form.title.trim() || "Le nom de ta campagne"}</h3>
        <p className="hint">
          {first
            ? `${NETWORK_LABELS[first.network]} · ${TASK_LABELS[first.contentType].toLowerCase()}`
            : "Réseau à choisir à l’étape 3"}
        </p>
        <p className="preview-foot">
          <span className="money">
            {rate ? `${formatFcfa(rate)} / 1 000 vues` : "Payé à la vue"}
          </span>
          {form.endsAt && <span className="hint">fin {typedDay(form.endsAt)}</span>}
        </p>
      </div>
    </section>
  );
}

/** The dark card beside: what the budget should bring. */
export function Estimate({
  title,
  quote,
  children,
}: {
  title: string;
  quote: Quote | null;
  children: ReactNode;
}) {
  return (
    <section className="panel dark estimate">
      <span>{title}</span>
      <strong>
        {quote?.estimatedViews
          ? `≈ ${quote.estimatedViews.toLocaleString("fr-FR")} vues`
          : "–"}
      </strong>
      {children}
    </section>
  );
}
