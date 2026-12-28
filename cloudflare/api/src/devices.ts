export interface Device {
  kind: "APP" | "PHONE" | "COMPUTER";
  // "Chrome · Windows", "Application Viewzo".
  label: string;
}

// First match wins: Edge, Opera and Samsung also say "Chrome", Chrome also
// says "Safari", iPads and Android also say "Mac OS X" and "Linux".
const BROWSERS: [RegExp, string][] = [
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
];
const SYSTEMS: [RegExp, string, Device["kind"]][] = [
  [/iPhone/, "iPhone", "PHONE"],
  [/iPad/, "iPad", "PHONE"],
  [/Android/, "Android", "PHONE"],
  [/Windows/, "Windows", "COMPUTER"],
  [/Mac OS X/, "Mac", "COMPUTER"],
  [/CrOS/, "Chromebook", "COMPUTER"],
  [/Linux/, "Linux", "COMPUTER"],
];

/** A signed-in device in words its owner recognises, from its User-Agent. */
export function deviceOf(userAgent: string | null): Device {
  const ua = userAgent ?? "";
  // The Flutter app sends Dart's own User-Agent.
  if (/^Dart\//.test(ua)) return { kind: "APP", label: "Application Viewzo" };
  const system = SYSTEMS.find(([re]) => re.test(ua));
  const browser = BROWSERS.find(([re]) => re.test(ua))?.[1];
  return {
    kind: system?.[2] ?? "COMPUTER",
    label: [browser, system?.[1]].filter(Boolean).join(" · ") || "Appareil inconnu",
  };
}
