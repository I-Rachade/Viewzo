"use client";

import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  api,
  logout as endSession,
  ModuleKey,
  modulesApi,
  notificationsApi,
  sessionVersion,
  StaffOverview,
  staffApi,
  Todo,
  UserView,
} from "@/lib/api";
import { onPush, renewPush } from "@/lib/push";

export type Mode = "CREATOR" | "ADVERTISER";

const MODE_KEY = "viewzo.mode";
const MODE_EVENT = "viewzo:mode";

function subscribeMode(onChange: () => void) {
  window.addEventListener(MODE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(MODE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

interface Session {
  // undefined while loading, null when logged out.
  user: UserView | null | undefined;
  mode: Mode;
  setMode: (mode: Mode) => void;
  unread: number;
  // What waits for this person, most urgent first.
  todo: Todo[];
  todoReady: boolean;
  // Counters and list, after something was read or done.
  refreshUnread: () => void;
  // Back-office counters for the menu, staff only.
  staff: StaffOverview | null;
  refreshStaff: () => void;
  // Modules the team switched on; menus of the others stay hidden.
  modules: ModuleKey[];
  refreshModules: () => void;
  logout: () => void;
  // After an API call that returns the updated account.
  updateUser: (user: UserView) => void;
}

const SessionContext = createContext<Session | null>(null);

export function useSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession outside SessionProvider");
  return session;
}

function readMode(): Mode | null {
  try {
    const m = localStorage.getItem(MODE_KEY);
    return m === "CREATOR" || m === "ADVERTISER" ? m : null;
  } catch {
    return null;
  }
}

// Who is logged in, for the menu. Reloads when the token changes (login,
// logout) and refreshes the counters every minute.
export function SessionProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [user, setUser] = useState<UserView | null | undefined>(undefined);
  const [unread, setUnread] = useState(0);
  const [todo, setTodo] = useState<Todo[] | null>(null);
  const [staff, setStaff] = useState<StaffOverview | null>(null);
  const [modules, setModules] = useState<ModuleKey[]>([]);
  const chosenMode = useSyncExternalStore(
    subscribeMode,
    readMode,
    () => null,
  );
  const loaded = useRef<number | undefined>(undefined);

  const refreshUnread = useCallback(() => {
    notificationsApi.unread().then((r) => setUnread(r.unread), () => {});
    notificationsApi.todo().then(setTodo, () => {});
  }, []);
  const refreshStaff = useCallback(() => {
    staffApi.overview().then(setStaff, () => {});
  }, []);
  const refreshModules = useCallback(() => {
    modulesApi.enabled().then(setModules, () => {});
  }, []);

  useEffect(() => {
    const current = sessionVersion();
    if (current === loaded.current) return;
    loaded.current = current;
    void (async () => {
      if (current < 0) {
        setUser(null);
        return;
      }
      let me: UserView;
      try {
        me = await api.me();
      } catch {
        // Expired: the API client already forgot the session. Offline or a
        // server error: keep the page as it is and try again on the next one.
        if (sessionVersion() < 0) setUser(null);
        else loaded.current = undefined;
        return;
      }
      if (loaded.current !== current) return;
      setUser(me);
      refreshUnread();
      refreshModules();
      if (me.isStaff) refreshStaff();
      // The browser's notifications follow the new session.
      renewPush();
    })();
  }, [pathname, refreshUnread, refreshStaff, refreshModules]);

  useEffect(() => {
    if (!user) return;
    const timer = setInterval(() => {
      refreshUnread();
      refreshModules();
      if (user.isStaff) refreshStaff();
    }, 60_000);
    // Back on the tab, or a push arrived: the bell is right at once.
    const back = () => {
      if (document.visibilityState === "visible") refreshUnread();
    };
    document.addEventListener("visibilitychange", back);
    const stopPush = onPush(refreshUnread);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", back);
      stopPush();
    };
  }, [user, refreshUnread, refreshStaff, refreshModules]);

  const types = new Set(user?.profiles.map((p) => p.type));
  const mode: Mode =
    chosenMode && types.has(chosenMode)
      ? chosenMode
      : types.has("CREATOR") || !types.has("ADVERTISER")
        ? "CREATOR"
        : "ADVERTISER";

  function setMode(m: Mode) {
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      // Storage blocked: the menu keeps the default profile.
    }
    window.dispatchEvent(new Event(MODE_EVENT));
  }

  function logout() {
    void endSession();
    loaded.current = sessionVersion();
    setUser(null);
    // The next person on this device must not see them.
    setUnread(0);
    setTodo(null);
    setStaff(null);
  }

  return (
    <SessionContext.Provider
      value={{
        user,
        mode,
        setMode,
        unread,
        todo: todo ?? [],
        todoReady: todo !== null,
        refreshUnread,
        staff,
        refreshStaff,
        modules,
        refreshModules,
        logout,
        updateUser: setUser,
      }}
    >
      {children}
    </SessionContext.Provider>
  );
}

/** Where to go after signing in: the page asked for, never another site. */
export function pageAfterLogin(wanted: string | null) {
  return wanted && /^\/[a-z]/.test(wanted) ? wanted : "/dashboard";
}

/** The login page, leading back to the current one. */
export function loginHere() {
  const here = window.location.pathname + window.location.search;
  return here === "/dashboard"
    ? "/login"
    : `/login?suite=${encodeURIComponent(here)}`;
}

// The logged-in user; sends visitors who aren't logged in to the login page,
// and back here once they are.
export function useRequireUser() {
  const router = useRouter();
  const { user } = useSession();
  useEffect(() => {
    if (user === null) router.replace(loginHere());
  }, [user, router]);
  return user ?? null;
}
