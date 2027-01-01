import { notificationsApi } from "./api";

// Notifications of the browser, sent by Firebase Cloud Messaging like those of
// the Android app (cloudflare/api/src/push.ts). These values are public: they
// only name the Firebase project and its web app, and the key pair's private
// half stays with Firebase. The Firebase SDK is loaded only once the person
// turns the notifications on.
const FIREBASE = {
  apiKey: "AIzaSyAf5Aw0r2R3ZGmFWuhzQBe-NVCnjt4eW9g",
  authDomain: "viewzo-313bc.firebaseapp.com",
  projectId: "viewzo-313bc",
  messagingSenderId: "557258277759",
  appId: "1:557258277759:web:e6462469c09ad527f7104a",
};
const VAPID_KEY =
  "BGNndHkN8pbf3GH6KNyH5v2s658uZjrfXwW1K86LetnQMFqt9-xtjDOcutTJtBvB37NbutZ1LeN4OcAbcUAPkkg";
// Shows the pushes and opens their link (public/push-sw.js).
const WORKER = "/push-sw.js";

// Turned off here: the browser only remembers its own permission, which stays.
const OFF_KEY = "viewzo.push-off";

export function pushTurnedOff(): boolean {
  try {
    return localStorage.getItem(OFF_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberOff(off: boolean) {
  try {
    if (off) localStorage.setItem(OFF_KEY, "1");
    else localStorage.removeItem(OFF_KEY);
  } catch {
    // Storage blocked: only for this visit.
  }
}

/** What the browser allows, or "unsupported" (old browser, iPhone outside the home screen). */
export type PushState = "unsupported" | "default" | "granted" | "denied";

export function pushState(): PushState {
  if (
    typeof window === "undefined" ||
    !("Notification" in window) ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window)
  ) {
    return "unsupported";
  }
  return Notification.permission;
}

async function messaging() {
  const [{ initializeApp, getApps }, m] = await Promise.all([
    import("firebase/app"),
    import("firebase/messaging"),
  ]);
  if (!(await m.isSupported())) return null;
  const app = getApps()[0] ?? initializeApp(FIREBASE);
  return { m, messaging: m.getMessaging(app) };
}

/** Registers this browser for the pushes of the signed-in person. */
async function register(): Promise<boolean> {
  const fcm = await messaging();
  if (!fcm) return false;
  const registration = await navigator.serviceWorker.register(WORKER);
  const token = await fcm.m.getToken(fcm.messaging, {
    vapidKey: VAPID_KEY,
    serviceWorkerRegistration: registration,
  });
  if (!token) return false;
  await notificationsApi.setPushToken(token);
  return true;
}

/** Asks the browser, then registers. Returns the new state. */
export async function enablePush(): Promise<PushState> {
  if (pushState() === "unsupported") return "unsupported";
  const answer = await Notification.requestPermission();
  if (answer !== "granted") return answer;
  await register();
  rememberOff(false);
  return "granted";
}

/** Stops the pushes on this browser; the browser's own permission stays. */
export async function disablePush(): Promise<void> {
  await notificationsApi.setPushToken(null);
  rememberOff(true);
  const fcm = await messaging().catch(() => null);
  if (fcm) await fcm.m.deleteToken(fcm.messaging).catch(() => false);
}

/**
 * After a sign-in: the token goes with the new session, and Firebase may have
 * renewed it. Silent when the person never said yes.
 */
export function renewPush(): void {
  if (pushState() !== "granted" || pushTurnedOff()) return;
  register().catch(() => {
    // Blocked network or Firebase down: the bell still shows everything.
  });
}

/** Calls back when a push arrives while a page of Viewzo is open. */
export function onPush(callback: () => void): () => void {
  if (pushState() === "unsupported") return () => {};
  const listener = (e: MessageEvent) => {
    if (e.data?.type === "viewzo-push") callback();
  };
  navigator.serviceWorker.addEventListener("message", listener);
  return () => navigator.serviceWorker.removeEventListener("message", listener);
}
