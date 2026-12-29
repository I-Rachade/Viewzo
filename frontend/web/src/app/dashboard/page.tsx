"use client";

import { useSession, useRequireUser } from "../_shell/session";
import { LoadingCard } from "../loading-card";
import { AdvertiserHome } from "./advertiser-home";
import { CreatorHome } from "./creator-home";

export default function DashboardPage() {
  const user = useRequireUser();
  const { mode } = useSession();
  if (!user) return <LoadingCard />;
  return mode === "ADVERTISER" ? <AdvertiserHome /> : <CreatorHome />;
}
