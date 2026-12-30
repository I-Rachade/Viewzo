import { call, parse, send, SocialNetwork } from "./api";

// "Mur en direct": the activity of real creators, read from what Viewzo
// already receives (cloudflare/api/src/live-wall.ts).

export type WallKind = "PUBLISHED" | "WARMUP" | "PROOF";

export interface WallTile {
  id: string;
  kind: WallKind;
  at: string;
  country: string;
  network: SocialNetwork;
  who: string;
  views: number | null;
  viewsLastHour: number | null;
  // Team only.
  label?: string | null;
  postUrl?: string | null;
  shotUrl?: string | null;
  videoUrl?: string | null;
  day?: number;
}

export interface WallTotals {
  activeCreators: number;
  viewsToday: number;
  countries: number;
  warmupsRunning: number;
}

export interface Wall {
  tiles: WallTile[];
  totals: WallTotals;
  updatedAt: string;
}

const query = (country: string) => (country ? `?country=${encodeURIComponent(country)}` : "");

export const liveWallApi = {
  /** Everything, for the team, in the member's countries. */
  team: (country = "") => call<Wall>(`/staff/live-wall${query(country)}`),
  /** Public posts and their views only, for brands and communication. */
  showcase: (country = "") => call<Wall>(`/live-wall${query(country)}`),
  /** A warm-up screen video, read with the member's token. */
  video: async (path: string) => {
    const res = await send(path, {});
    if (!res.ok) await parse(res);
    return res.blob();
  },
};

/** How often the wall asks for news. */
export const WALL_REFRESH_MS = 10_000;
