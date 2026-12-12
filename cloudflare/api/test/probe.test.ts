import { env, SELF } from "cloudflare:test";
import { ProtoMessageFetchResult } from "tiktok-live-proto/v3";
import { describe, expect, it } from "vitest";
import { cookieHeader, normalizeUsername, pushUrl } from "../src/tiktok";

const API = "https://api.test/_probe";
const AUTH = { authorization: "Bearer probe-token-for-tests" };

async function hmac(secret: string, data: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

describe("phase 1 measurement routes", () => {
  it("ask for the probe token, except the latency page", async () => {
    expect((await SELF.fetch(`${API}/db`)).status).toBe(401);
    expect((await SELF.fetch(`${API}/db`, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    expect((await SELF.fetch(`${API}/db?token=probe-token-for-tests`)).status).toBe(200);
    const page = await SELF.fetch(API);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Mesure de latence");
  });

  it("answer a D1 read with its timing", async () => {
    const body = (await (await SELF.fetch(`${API}/db`, { headers: AUTH })).json()) as any;
    expect(body).toHaveProperty("d1Ms");
    expect(typeof body.users).toBe("number");
  });

  it("keep Zedeka webhooks with the signature checked on the raw body", async () => {
    const raw = JSON.stringify({ delivery: { ref: "ZD-1", status: "DELIVERED" } });
    const ts = String(Math.floor(Date.now() / 1000));
    const good = "sha256=" + (await hmac("zedeka-test-secret", `${ts}.${raw}`));
    const send = (signature: string) =>
      SELF.fetch(`${API}/webhooks/zedeka`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-zedeka-timestamp": ts, "x-zedeka-signature": signature },
        body: raw,
      });
    expect((await send(good)).status).toBe(200);
    expect((await send("sha256=00")).status).toBe(200);
    const list = (await (await SELF.fetch(`${API}/webhooks`, { headers: AUTH })).json()) as any[];
    const zedeka = list.filter((w) => w.provider === "zedeka").map((w) => w.signature);
    expect(zedeka).toEqual(expect.arrayContaining(["valide", "invalide"]));
    // The signature header itself is never stored.
    expect(list.every((w) => !w.headers.includes(good))).toBe(true);
    expect((await SELF.fetch(`${API}/webhooks/inconnu`, { method: "POST", body: "{}" })).status).toBe(404);
  });

  it("does not exist without the PROBE_TOKEN secret", async () => {
    const { default: worker } = await import("../src/index");
    const res = await worker.fetch(new Request(`${API}/db`, { headers: AUTH }), { ...env, PROBE_TOKEN: undefined } as never, {
      waitUntil() {},
      passThroughOnException() {},
    } as never);
    expect(res.status).toBe(404);
  });
});

describe("TikTok connection helpers", () => {
  it("normalize the username", () => {
    for (const input of ["@ama.tg", "ama.tg", "https://www.tiktok.com/@ama.tg/live", " ama.tg "]) {
      expect(normalizeUsername(input)).toBe("ama.tg");
    }
  });

  it("turn the sign server's cookies into a Cookie header", () => {
    expect(cookieHeader("ttwid=abc; Path=/; Domain=.tiktok.com, tt_csrf_token=xyz; Secure")).toBe(
      "ttwid=abc; tt_csrf_token=xyz",
    );
    expect(cookieHeader("a=1; b=2")).toBe("a=1; b=2");
  });

  it("build the WebSocket address from the first fetch", () => {
    const first = {
      ...ProtoMessageFetchResult.decode(new Uint8Array()),
      pushServer: "wss://webcast16-ws-useast1a.tiktok.com/webcast/im/ws_proxy/ws_reuse_supplement/",
      cursor: "c-1",
      internalExt: "ext-1",
      routeParams: { im_path: "/webcast/im/fetch/" },
    };
    const url = new URL(pushUrl(first, "7300"));
    expect(url.protocol).toBe("https:");
    expect(url.searchParams.get("room_id")).toBe("7300");
    expect(url.searchParams.get("cursor")).toBe("c-1");
    expect(url.searchParams.get("internal_ext")).toBe("ext-1");
    expect(url.searchParams.get("im_path")).toBe("/webcast/im/fetch/");
    expect(url.search.endsWith("&version_code=270000")).toBe(true);
  });
});
