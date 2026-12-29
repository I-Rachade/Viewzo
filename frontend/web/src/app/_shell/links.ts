// Notifications and "À faire" name pages the app and the web share; some have
// another address here.
const RENAMED: Record<string, string> = {
  "/wallet": "/portefeuille",
  "/resultats": "/publications",
  "/taches": "/publications",
};

/** The web page behind a link of the API; null when it is not one of ours. */
export function webLink(link: string | null) {
  if (!link || !/^\/[a-z]/.test(link)) return null;
  const [path, query] = link.split("?");
  const page = RENAMED[path] ?? path;
  return query ? `${page}?${query}` : page;
}
