import { Question } from "@/lib/help";

/** Questions that open on their answer; works before the page's scripts. */
export function Questions({
  items,
  open,
}: {
  items: Question[];
  // Id of the one already open.
  open?: string;
}) {
  return (
    <div className="questions">
      {items.map((q) => (
        <details key={q.id} id={q.id} open={q.id === open || undefined}>
          <summary>{q.title}</summary>
          <div>{q.answer}</div>
        </details>
      ))}
    </div>
  );
}
