import { ReactNode } from "react";
import { PublicHead } from "../_shell/public-head";
import { supportLink } from "@/lib/legal";

/** The Viewzo ring with a word inside, for a page with nothing to show. */
export function StatusPage({
  word,
  title,
  text,
  problem,
  children,
}: {
  word: string;
  title: string;
  text: string;
  // Already typed in the message to the team.
  problem: string;
  children: ReactNode;
}) {
  const contact = supportLink(problem);
  return (
    <>
      <PublicHead />
      <div className="status-page">
        <svg
          className="status-ring"
          width="150"
          height="150"
          viewBox="0 0 150 150"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="status-ring" x1="0" x2="1">
              <stop stopColor="#8b74ff" />
              <stop offset="1" stopColor="#ff6b6b" />
            </linearGradient>
          </defs>
          <circle
            cx="75"
            cy="75"
            r="60"
            fill="none"
            stroke="url(#status-ring)"
            strokeWidth="12"
            strokeDasharray="52 10.83"
            strokeLinecap="round"
          />
          <text x="75" y="85" textAnchor="middle">
            {word}
          </text>
        </svg>
        <h1>{title}</h1>
        <p>{text}</p>
        <div className="page-actions">{children}</div>
        {contact && (
          <p>
            Un problème ?{" "}
            <a href={contact} target="_blank" rel="noreferrer">
              Écris-nous sur WhatsApp
            </a>
          </p>
        )}
      </div>
    </>
  );
}
