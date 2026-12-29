"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { CAN_MODERATE, CAN_PAY } from "@/lib/api";
import { loginHere, useSession } from "../../_shell/session";

/** Sends people who aren't on the team away from back-office pages. */
export function useStaffOnly() {
  const router = useRouter();
  const { user } = useSession();
  useEffect(() => {
    if (user === null) router.replace(loginHere());
    else if (user && !user.isStaff) router.replace("/dashboard");
  }, [user, router]);
  return !!user?.isStaff;
}

/**
 * The member and what their role allows, null while it is not known. The API
 * checks each action again.
 */
export function useMember() {
  const allowed = useStaffOnly();
  const { user, staff, refreshStaff } = useSession();
  if (!allowed || !user || !staff) return null;
  const role = staff.me.staffRole;
  return {
    id: user.id,
    role,
    countries: staff.me.countries,
    moderates: CAN_MODERATE.includes(role),
    pays: CAN_PAY.includes(role),
    admin: role === "SUPER_ADMIN",
    counts: staff,
    refresh: refreshStaff,
  };
}
