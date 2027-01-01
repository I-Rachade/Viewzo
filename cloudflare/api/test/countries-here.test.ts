import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

async function here(headers: Record<string, string> = {}) {
  const res = await SELF.fetch("https://api.test/countries/here", { headers });
  return { status: res.status, cache: res.headers.get("cache-control"), body: await res.json() };
}

describe("GET /countries/here", () => {
  it("gives the country of the visit and keeps nothing", async () => {
    const r = await here({ "cf-ipcountry": "ci" });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ country: "CI" });
    expect(r.cache).toBe("private, no-store");
  });

  it("gives null when the country is unknown or hidden", async () => {
    expect((await here()).body).toEqual({ country: null });
    expect((await here({ "cf-ipcountry": "XX" })).body).toEqual({ country: null });
    expect((await here({ "cf-ipcountry": "T1" })).body).toEqual({ country: null });
  });
});
