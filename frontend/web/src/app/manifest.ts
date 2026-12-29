import type { MetadataRoute } from "next";

// Lets a phone put Viewzo on its home screen, opening without browser bars.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Viewzo",
    short_name: "Viewzo",
    description: "Tes vues, payées par Mobile Money.",
    lang: "fr",
    start_url: "/dashboard",
    display: "standalone",
    background_color: "#16151d",
    theme_color: "#16151d",
    categories: ["business", "social"],
    icons: [
      { src: "/icones/192.png", sizes: "192x192", type: "image/png" },
      { src: "/icones/512.png", sizes: "512x512", type: "image/png" },
      {
        src: "/icones/512-pleine.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
