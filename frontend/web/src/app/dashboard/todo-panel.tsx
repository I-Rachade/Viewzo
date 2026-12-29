"use client";

import Link from "next/link";
import { ReactNode } from "react";
import { useSession } from "../_shell/session";
import { Empty } from "../_ui/parts";
import { TodoRow } from "../_ui/todo-row";

// Beyond these, the page of all actions.
const SHOWN = 5;

/** What the person has to do on the side they are looking at. */
export function useTodo() {
  const { todo, todoReady, mode } = useSession();
  return { ready: todoReady, items: todo.filter((t) => t.side === mode) };
}

export function TodoPanel({ children }: { children: ReactNode }) {
  const { ready, items } = useTodo();
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>À faire maintenant</h2>
        {items.length > SHOWN && (
          <Link href="/notifications">Voir les {items.length}</Link>
        )}
      </div>
      {!ready ? (
        <div className="skeleton" />
      ) : items.length ? (
        <ul className="list">
          {items.slice(0, SHOWN).map((t) => (
            <TodoRow key={t.id} todo={t} />
          ))}
        </ul>
      ) : (
        <Empty icon="check" title="Tu es à jour">
          {children}
        </Empty>
      )}
    </section>
  );
}
