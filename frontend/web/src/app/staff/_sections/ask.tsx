"use client";

import { FormEvent, ReactNode, useCallback, useState } from "react";
import { Modal } from "../../_ui/modal";

interface Question {
  title: string;
  text?: ReactNode;
  // The button that goes on.
  action: string;
  danger?: boolean;
  // Asks for a text too; its label says who reads it.
  reason?: { label: string; placeholder?: string; ideas?: string[] };
}

/**
 * Asks before a step that moves money or reaches someone. `ask` answers with
 * the text written ("" when none is asked), or null when given up.
 */
export function useAsk() {
  const [open, setOpen] = useState<{
    question: Question;
    answer: (text: string | null) => void;
  } | null>(null);
  const ask = useCallback(
    (question: Question) =>
      new Promise<string | null>((resolve) =>
        setOpen({
          question,
          answer: (text) => {
            setOpen(null);
            resolve(text);
          },
        }),
      ),
    [],
  );
  return {
    ask,
    dialog: open && (
      <AskDialog question={open.question} onAnswer={open.answer} />
    ),
  };
}

function AskDialog({
  question: q,
  onAnswer,
}: {
  question: Question;
  onAnswer: (text: string | null) => void;
}) {
  const [text, setText] = useState("");
  const ready = !q.reason || text.trim().length >= 3;
  function submit(e: FormEvent) {
    e.preventDefault();
    if (ready) onAnswer(text.trim());
  }
  return (
    <Modal title={q.title} onClose={() => onAnswer(null)}>
      <form className="stack" onSubmit={submit}>
        {q.text && <p>{q.text}</p>}
        {q.reason && (
          <Reason
            label={q.reason.label}
            placeholder={q.reason.placeholder}
            ideas={q.reason.ideas}
            value={text}
            onChange={setText}
            long
          />
        )}
        <div className="modal-actions">
          <button
            type="button"
            className="secondary"
            onClick={() => onAnswer(null)}
          >
            Annuler
          </button>
          <button className={q.danger ? "danger" : ""} disabled={!ready}>
            {q.action}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Why, with the usual answers one tap away; the text stays editable. */
export function Reason({
  label,
  ideas = [],
  value,
  onChange,
  placeholder,
  long,
}: {
  label: string;
  ideas?: string[];
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  long?: boolean;
}) {
  const field = {
    value,
    placeholder,
    maxLength: 300,
    "aria-label": label,
  };
  return (
    <div className="field">
      <span className="field-name">{label}</span>
      {ideas.length > 0 && (
        <div className="filters wrap" role="group" aria-label={`${label} : idées`}>
          {ideas.map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={value === r}
              onClick={() => onChange(value === r ? "" : r)}
            >
              {r}
            </button>
          ))}
        </div>
      )}
      {long ? (
        <textarea
          {...field}
          rows={3}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <input {...field} onChange={(e) => onChange(e.target.value)} />
      )}
    </div>
  );
}
