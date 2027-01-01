import type { NextConfig } from "next";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

// Sent with every page: no framing (clickjacking), no MIME guessing, and
// scripts, data and images only from Viewzo and its API.
const SECURITY_HEADERS = [
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      // Next.js inlines its bootstrap scripts and styles; dev reloads need eval.
      `script-src 'self' 'unsafe-inline'${
        process.env.NODE_ENV === "production" ? "" : " 'unsafe-eval'"
      }`,
      "style-src 'self' 'unsafe-inline'",
      `img-src 'self' data: blob: ${API_URL} https:`,
      // Videos read with the member's token play from blob: links (warm-up
      // proofs, the live wall); campaign files come from the API.
      `media-src 'self' blob: ${API_URL}`,
      // Parts of big campaign files go straight to R2 (EU), with a URL the API
      // signed for that part alone (cloudflare/api/src/direct-upload.ts).
      // The browser's notifications register with Firebase (src/lib/push.ts).
      `connect-src 'self' ${API_URL} https://*.eu.r2.cloudflarestorage.com https://firebaseinstallations.googleapis.com https://fcmregistrations.googleapis.com`,
      "font-src 'self' data:",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
    ].join("; "),
  },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Strict-Transport-Security",
    value: "max-age=31536000; includeSubDomains",
  },
  {
    key: "Permissions-Policy",
    // The site itself may ask for the position (Zedeka delivery, pickup point)
    // and for the camera (identity check on a computer).
    value: "camera=(self), microphone=(), geolocation=(self)",
  },
];

const nextConfig: NextConfig = {
  // Self-contained server for the Docker image (see Dockerfile).
  output: "standalone",
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
  // Older names of pages, kept for bookmarks and links in messages.
  async redirects() {
    return [
      { source: "/wallet", destination: "/portefeuille", permanent: false },
      { source: "/resultats", destination: "/publications", permanent: false },
    ];
  },
  cacheComponents: true,
  partialPrefetching: true,
};

export default nextConfig;
