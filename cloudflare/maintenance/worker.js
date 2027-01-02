// Every address of the site answers this page with 503 and Retry-After, so
// that browsers and search engines know it is for a short while.
const PAGE = `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Viewzo revient dans quelques minutes</title>
<style>
  :root { --bg:#f7f7fb; --surface:#fff; --text:#16151d; --muted:#6b6a78; --accent:#5b3df5; --border:#e3e2ec; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0f0e14; --surface:#1a1922; --text:#f4f3f8; --muted:#a3a1b3; --border:#2c2a38; } }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; padding:24px;
    background:var(--bg); color:var(--text); font:16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width:440px; width:100%; background:var(--surface); border:1px solid var(--border);
    border-radius:20px; padding:32px 28px; text-align:center; }
  .logo { width:48px; height:48px; border-radius:14px; background:var(--accent); color:#fff;
    display:inline-grid; place-items:center; font-weight:800; font-size:24px; margin-bottom:16px; }
  h1 { font-size:22px; margin:0 0 8px; }
  p { color:var(--muted); margin:0 0 20px; }
  a { display:inline-block; background:var(--accent); color:#fff; text-decoration:none;
    padding:12px 20px; border-radius:12px; font-weight:600; }
  small { display:block; margin-top:20px; color:var(--muted); }
</style>
</head>
<body>
<main>
  <div class="logo" aria-hidden="true">V</div>
  <h1>Viewzo revient dans quelques minutes</h1>
  <p>Nous faisons une petite intervention sur l'application. Tes gains, tes campagnes et ton argent sont en sécurité, rien n'est perdu.</p>
  <a href="/">Réessayer</a>
  <small>Ton audience vaut de l'argent. Tes vues, payées.</small>
</main>
</body>
</html>`;

export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);
    const headers = { "Retry-After": "300", "Cache-Control": "no-store" };
    if (pathname === "/version.json") {
      return Response.json({ version: "maintenance" }, { status: 503, headers });
    }
    return new Response(PAGE, { status: 503, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
  },
};
