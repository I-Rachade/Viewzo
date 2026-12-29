"use client";

import { useCallback, useEffect, useState } from "react";
import {
  accountsApi,
  ClosedTask,
  creatorApi,
  CreatorAssignment,
  CreatorTask,
  MyAccount,
} from "@/lib/api";
import { useRequireUser } from "../_shell/session";

export interface Work {
  tasks: CreatorTask[];
  closed: ClosedTask[];
  posts: CreatorAssignment[];
  accounts: MyAccount[];
}

/** Tasks, posts and accounts of the person: what most creator pages need. */
export function useWork() {
  const user = useRequireUser();
  const [work, setWork] = useState<Work | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(
    () =>
      Promise.all([
        creatorApi.tasks(),
        creatorApi.closedTasks(),
        creatorApi.assignments(),
        accountsApi.list(),
      ]).then(
        ([tasks, closed, posts, accounts]) => {
          setWork({ tasks, closed, posts, accounts });
          setError(null);
        },
        (e) => setError((e as Error).message),
      ),
    [],
  );

  useEffect(() => {
    if (user) void reload();
  }, [user, reload]);

  return { user, work, error, reload };
}
