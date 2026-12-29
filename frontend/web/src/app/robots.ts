import type { MetadataRoute } from "next";

// Search engines read the public pages; the others only lead to the sign-in.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/staff", "/dashboard", "/payments/"],
    },
  };
}
