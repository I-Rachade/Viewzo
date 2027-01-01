// Home page map: the drawing's frame, the Togo cities and the sample posts.
//
// The maps in public/carte are drawn once (Natural Earth, Mercator) into a
// 1440×810 "scene". Every position here is in that scene.

/** Camera per zoom level: translate (scene px) then scale. */
export const CAMERA = {
  af: [0, 0, 1],
  wa: [-1219.6, -198.2, 2.6],
  tg: [-11957.5, -3982.5, 15],
} as const;

export type Level = keyof typeof CAMERA;

/** The part of the scene that must stay in view at every level. */
export const FOCUS = { x: 600, y: 30, w: 820, h: 760 };

/** togo-zoom.svg covers the "tg" frame with this margin around it. */
export const ZOOM_SIZE = { w: 2880, h: 1620, x: -720, y: -405 };

/** Centre of each African country, for its "ouvert" label. */
export const MIDDLE: Record<string, [number, number]> = {
  AO: [1000.5, 462.6], BF: [846, 263.7], BI: [1099.3, 389.8], BJ: [878.7, 285.2],
  BW: [1050.6, 545.6], CD: [1049.5, 386.1], CF: [1024, 310.1], CG: [981.9, 369.6],
  CI: [815.4, 301.5], CM: [962.1, 317], CV: [668.1, 233.3], DJ: [1201, 268.1],
  DZ: [881, 125.2], EG: [1099.2, 141.7], EH: [762.4, 162.3], ER: [1171.2, 238.2],
  ET: [1177.2, 293.3], GA: [954.5, 367.6], GH: [850.3, 298.9], GM: [736.7, 254.1],
  GN: [772.4, 278.7], GQ: [942.9, 349.2], GW: [740.3, 265.6], KE: [1162.8, 358],
  KM: [1210, 458.7], LR: [785.3, 311], LS: [1086.1, 611.1], LY: [1004.1, 136.7],
  MA: [793.4, 110.4], MG: [1234, 521.9], ML: [831.8, 220.9], MR: [777.2, 196.3],
  MU: [1321.2, 528.8], MW: [1134.7, 469.9], MZ: [1144.4, 504.5], NA: [997.9, 545.7],
  NE: [935.4, 220.6], NG: [924.9, 285.5], RW: [1099.7, 378.8], SC: [1304.4, 400.2],
  SD: [1100, 232.3], SL: [765.6, 294], SN: [744.1, 246.5], SO: [1226.3, 324.5],
  SS: [1102.3, 304.1], ST: [913.9, 359.3], SZ: [1112.2, 583.7], TD: [1009.4, 237.6],
  TG: [867.7, 294.3], TN: [936.5, 71.3], TZ: [1138.9, 413.4], UG: [1119.3, 352.6],
  ZA: [1060.5, 606.9], ZM: [1082.4, 471.9], ZW: [1099.2, 518.1],
};

/** Countries in the middle of Africa: seen better from the whole continent. */
export const FAR = ["AO", "BI", "CD", "CF", "CG", "GA", "GQ", "ST", "RW"];

export type Post = {
  who: string;
  initials: string;
  network: string;
  likes: string;
  views: number;
  /** FCFA for 1 000 checked views (cloudflare/api/src/pricing.ts). */
  rate: 450 | 585 | 720;
  tint: string;
  picture: number;
};

export type City = {
  key: string;
  name: string;
  /** Position at the "tg" level. */
  x: number;
  y: number;
  /** Label on the left of the dot. */
  left?: boolean;
  /** Sample number of creators. */
  creators: number;
  posts: Post[];
};

export const PICTURES = [
  "linear-gradient(135deg,#ff6b6b,#8b74ff)",
  "linear-gradient(135deg,#5b3df5,#c9beff)",
  "linear-gradient(135deg,#1fa971,#ddf6e8)",
  "linear-gradient(135deg,#ffb020,#ff6b6b)",
];

// Samples only, shown with an "Exemple" mark: no real creator appears on the
// home page without their written agreement.
export const CITIES: City[] = [
  {
    key: "dapaong", name: "Dapaong", x: 968, y: 147, left: true, creators: 14,
    posts: [{ who: "@savanes.vibes", initials: "SV", network: "TikTok", likes: "940", views: 4000, rate: 585, tint: "#ffd27a", picture: 3 }],
  },
  {
    key: "kara", name: "Kara", x: 1086, y: 307, creators: 38,
    posts: [
      { who: "@kofi.style", initials: "KS", network: "Instagram", likes: "860", views: 5000, rate: 450, tint: "#c9beff", picture: 1 },
      { who: "@kara.rires", initials: "KR", network: "TikTok", likes: "3,2 k", views: 9000, rate: 720, tint: "#ffd27a", picture: 3 },
    ],
  },
  {
    key: "sokode", name: "Sokodé", x: 1079, y: 376, creators: 29,
    posts: [{ who: "@edem.foot", initials: "EF", network: "TikTok", likes: "1,4 k", views: 8000, rate: 720, tint: "#ffd27a", picture: 3 }],
  },
  {
    key: "atakpame", name: "Atakpamé", x: 1079, y: 553, creators: 22,
    posts: [{ who: "@mawuli.tech", initials: "MT", network: "YouTube", likes: "410", views: 3000, rate: 585, tint: "#c9beff", picture: 1 }],
  },
  {
    key: "kpalime", name: "Kpalimé", x: 1019, y: 628, left: true, creators: 31,
    posts: [
      { who: "Statut de Yawa", initials: "Y", network: "WhatsApp Statut", likes: "—", views: 1500, rate: 450, tint: "#7be0b0", picture: 2 },
      { who: "@kpalime.nature", initials: "KN", network: "Instagram", likes: "720", views: 2000, rate: 450, tint: "#7be0b0", picture: 2 },
    ],
  },
  {
    key: "aneho", name: "Aného", x: 1134, y: 709, creators: 17,
    posts: [{ who: "@dzifa.beaute", initials: "DB", network: "Instagram", likes: "530", views: 2000, rate: 450, tint: "#ff9f8f", picture: 0 }],
  },
  {
    key: "lome", name: "Lomé", x: 1089, y: 723, left: true, creators: 412,
    posts: [
      { who: "@ama.cuisine", initials: "AC", network: "TikTok", likes: "2,1 k", views: 12000, rate: 585, tint: "#ff9f8f", picture: 0 },
      { who: "@lome.by.night", initials: "LN", network: "Instagram", likes: "1,1 k", views: 6000, rate: 450, tint: "#c9beff", picture: 1 },
    ],
  },
];

/** The live feed, in order: each post with its city. */
export const FEED = ["lome", "kara", "kpalime", "sokode", "lome", "atakpame", "aneho", "dapaong", "lome", "kara"].map(
  (key, i) => {
    const city = CITIES.find((c) => c.key === key)!;
    return { city, post: city.posts[i % city.posts.length] };
  },
);

export const gainOf = (p: Post) => Math.floor((p.views * p.rate) / 1000);
