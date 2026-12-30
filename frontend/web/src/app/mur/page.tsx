"use client";

import { useRequireUser } from "../_shell/session";
import { LoadingCard } from "../loading-card";
import { LiveWall } from "./wall";

/** The showcase: public posts of real creators and their views, live. */
export default function MurPage() {
  const user = useRequireUser();
  if (!user) return <LoadingCard />;
  return <LiveWall mode="showcase" />;
}
