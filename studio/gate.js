// Viewzo gate, put first in the studio's index.html by viewzo.mjs. The
// editor's own script only starts while the team has switched the module
// VIDEO_STUDIO on in the back-office (Pays et modules).
(function () {
  var API = "__VIEWZO_API__";
  var HOME = "__VIEWZO_HOME__";
  // The editor's entry script, taken out of index.html by viewzo.mjs.
  var src = "__OPENREEL_ENTRY__";

  // French unless the person picked another language in the editor.
  try {
    if (!localStorage.getItem("openreel.language")) {
      localStorage.setItem("openreel.language", "fr");
    }
  } catch (e) {}

  function start() {
    var s = document.createElement("script");
    s.type = "module";
    s.crossOrigin = "";
    s.setAttribute("data-openreel-entry", "");
    s.src = src;
    document.head.appendChild(s);
  }

  function closed(title, text, retry) {
    var show = function () {
      var root = document.getElementById("root");
      var box = document.createElement("main");
      box.style.cssText =
        "position:fixed;inset:0;display:grid;place-content:center;justify-items:center;gap:14px;" +
        "background:#0b0d12;color:#f5f6f8;font:16px system-ui,sans-serif;text-align:center;padding:24px";
      var h = document.createElement("strong");
      h.style.fontSize = "22px";
      h.textContent = title;
      var p = document.createElement("p");
      p.style.cssText = "margin:0;max-width:420px;color:#b8bcc6";
      p.textContent = text;
      var a = document.createElement(retry ? "button" : "a");
      a.style.cssText =
        "cursor:pointer;border:0;border-radius:10px;padding:10px 20px;background:#7c3aed;color:#fff;" +
        "font:600 15px system-ui,sans-serif;text-decoration:none";
      if (retry) {
        a.textContent = "Réessayer";
        a.addEventListener("click", function () { location.reload(); });
      } else {
        a.textContent = "Retour à Viewzo";
        a.href = HOME;
      }
      box.append(h, p, a);
      (root || document.body).append(box);
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", show, { once: true });
    } else {
      show();
    }
  }

  fetch(API + "/modules", { credentials: "omit" })
    .then(function (r) {
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    })
    .then(function (keys) {
      if (Array.isArray(keys) && keys.indexOf("VIDEO_STUDIO") >= 0) {
        start();
      } else {
        closed(
          "Studio vidéo indisponible",
          "Le Studio vidéo de Viewzo n’est pas ouvert pour le moment.",
          false,
        );
      }
    })
    .catch(function () {
      closed("Connexion impossible", "Vérifie ta connexion internet puis réessaie.", true);
    });
})();
