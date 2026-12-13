import type { NextConfig } from "next";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

// Google sign-in (Google Identity Services): its script, its button frame
// and its own calls.
const GOOGLE = "https://accounts.google.com/gsi/";

// Sent with every page: no framing (clickjacking), no MIME guessing, and
// scripts, data and images only from Viewzo, its API and Google sign-in.
const SECURITY_HEADERS = [
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      // Next.js inlines its bootstrap scripts and styles; dev reloads need eval.
      `script-src 'self' 'unsafe-inline' ${GOOGLE}client${
        process.env.NODE_ENV === "production" ? "" : " 'unsafe-eval'"
      }`,
      `style-src 'self' 'unsafe-inline' ${GOOGLE}style`,
      `frame-src ${GOOGLE}`,
      `img-src 'self' data: blob: ${API_URL} https:`,
      `connect-src 'self' ${API_URL} ${GOOGLE}`,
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
    // The site itself may ask for the position (Zedeka delivery, pickup point).
    value: "camera=(), microphone=(), geolocation=(self)",
  },
];

const nextConfig: NextConfig = {
  // Self-contained server for the Docker image (see Dockerfile).
  output: "standalone",
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
  cacheComponents: true,
  partialPrefetching: true,
};

export default nextConfig;
