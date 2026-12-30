"use client";

import { LoadingCard } from "../../loading-card";
import { LiveWall } from "../../mur/wall";
import { useMember } from "../_sections/use-staff";

/** The team's wall: posts, warm-up timers and screen videos, live. */
export default function StaffMurPage() {
  const me = useMember();
  if (!me) return <LoadingCard />;
  return <LiveWall mode="team" />;
}
