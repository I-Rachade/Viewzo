"use client";

import { useRequireUser, useSession } from "../_shell/session";
import { LoadingCard } from "../loading-card";
import { AdvertiserWallet } from "./advertiser-wallet";
import { CreatorWallet } from "./creator-wallet";

// A creator comes to be paid, an advertiser to top up: two pages.
export default function WalletPage() {
  const user = useRequireUser();
  const { mode } = useSession();
  if (!user) return <LoadingCard />;
  return mode === "ADVERTISER" ? <AdvertiserWallet /> : <CreatorWallet />;
}
