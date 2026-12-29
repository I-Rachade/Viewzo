"use client";

import { useEffect, useRef } from "react";

// As long as the CSS animation: it runs in, waits and leaves.
const SHOWN_MS = 3200;

/** Shows `message` for a few seconds, then `onDone` clears it. */
export function Toast({
  message,
  onDone,
}: {
  message: string;
  onDone: () => void;
}) {
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    // A timer, not the animation's end: some people have animations off.
    const timer = setTimeout(() => done.current(), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [message]);
  return (
    <div className="toast" role="status">
      {message}
    </div>
  );
}
