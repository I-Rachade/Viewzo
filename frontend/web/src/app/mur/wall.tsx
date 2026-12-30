"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { NETWORK_LABELS } from "@/lib/api";
import { count } from "@/lib/format";
import { liveWallApi, Wall, WALL_REFRESH_MS, WallTile } from "@/lib/live-wall";
import { Icon } from "../_shell/icons";
import { countryName, flagOf } from "../country-select";
import { LoadingCard } from "../loading-card";
import styles from "./wall.module.css";

type Mode = "team" | "showcase";

// A warm-up session lasts 15 minutes.
const SESSION_MS = 15 * 60_000;

const KIND_LABELS: Record<WallTile["kind"], string> = {
  PUBLISHED: "Publiée",
  WARMUP: "Échauffement",
  PROOF: "Preuve vidéo",
};

// One colour pair per network, for posts without a capture.
const NETWORK_SHADES: Record<string, [string, string]> = {
  TIKTOK: ["#ff6b6b", "#8b74ff"],
  INSTAGRAM: ["#ff8fab", "#6a0572"],
  FACEBOOK: ["#5b3df5", "#16151d"],
  YOUTUBE: ["#ff6b6b", "#7a1020"],
  WHATSAPP_STATUS: ["#1fa971", "#0b3d2a"],
  SNAPCHAT: ["#ffb020", "#ff6b6b"],
  X: ["#3a3946", "#0b0a10"],
  LINKEDIN: ["#00b4d8", "#023e8a"],
  THREADS: ["#6b6a78", "#16151d"],
  TELEGRAM: ["#00b4d8", "#5b3df5"],
};

function ago(at: string, now: number) {
  const s = Math.max(0, Math.round((now - new Date(at).getTime()) / 1000));
  if (s < 60) return `il y a ${s} s`;
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  return `il y a ${Math.round(s / 3600)} h`;
}

function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** The wall itself, for the team (everything) or the showcase (public posts). */
export function LiveWall({ mode }: { mode: Mode }) {
  const team = mode === "team";
  const [wall, setWall] = useState<Wall | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [country, setCountry] = useState("");
  const [countries, setCountries] = useState<string[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [tv, setTv] = useState(false);
  const seen = useRef<Set<string>>(new Set());
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const box = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const next = await (team ? liveWallApi.team(country) : liveWallApi.showcase(country));
      const added = new Set(next.tiles.filter((t) => seen.current.size && !seen.current.has(t.id)).map((t) => t.id));
      next.tiles.forEach((t) => seen.current.add(t.id));
      setFresh(added);
      setWall(next);
      setError(null);
      if (!country) {
        setCountries((old) => [...new Set([...old, ...next.tiles.map((t) => t.country)])].sort());
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }, [team, country]);

  // News every 10 seconds while the page is in view.
  useEffect(() => {
    load();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, WALL_REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);

  // The warm-up timers tick every second.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const on = () => setTv(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);

  function toggleTv() {
    if (document.fullscreenElement) document.exitFullscreen();
    else box.current?.requestFullscreen?.();
  }

  if (!wall && !error) return <LoadingCard />;
  const tiles = wall?.tiles ?? [];
  const totals = wall?.totals;

  return (
    <div ref={box} className={`${styles.wall} ${tv ? styles.tv : ""}`}>
      <header className={styles.head}>
        <div className={styles.title}>
          <h1>Mur en direct</h1>
          <span className={styles.live}>EN DIRECT</span>
        </div>
        {totals && (
          <div className={styles.stats}>
            <Stat n={totals.activeCreators} label="créateurs actifs (24 h)" />
            <Stat n={totals.viewsToday} label="vues mesurées aujourd’hui" good />
            <Stat n={totals.countries} label="pays" />
            {team && <Stat n={totals.warmupsRunning} label="échauffements en cours" />}
          </div>
        )}
      </header>

      <div className={styles.bar}>
        <div className={styles.tabs} role="tablist" aria-label="Pays">
          <button role="tab" aria-selected={!country} className={!country ? styles.on : ""} onClick={() => setCountry("")}>
            Tous les pays
          </button>
          {countries.map((c) => (
            <button
              key={c}
              role="tab"
              aria-selected={country === c}
              className={country === c ? styles.on : ""}
              onClick={() => setCountry(c)}
            >
              {flagOf(c)} {countryName(c)}
            </button>
          ))}
        </div>
        <button className={styles.tvButton} onClick={toggleTv}>
          <Icon name="computer" size={16} /> {tv ? "Quitter le mode télé" : "Mode télé"}
        </button>
      </div>

      {error && <p className={styles.error}>{error}</p>}

      {tiles.length === 0 ? (
        <div className={styles.empty}>
          <Icon name="live" size={28} />
          <p>Aucune activité pour le moment.</p>
          <p className={styles.muted}>Les publications et les échauffements apparaissent ici dès qu’ils arrivent.</p>
        </div>
      ) : (
        <div className={styles.grid}>
          {tiles.map((t) => (
            <Phone key={t.id} tile={t} now={now} fresh={fresh.has(t.id)} />
          ))}
        </div>
      )}

      <footer className={styles.foot}>
        <div className={styles.ticker}>
          {tiles.slice(0, 3).map((t) => (
            <span key={t.id}>
              {flagOf(t.country)} <b>{t.who}</b> {sentence(t)} · {ago(t.at, now)}
            </span>
          ))}
        </div>
        <span>
          {team ? "Vue équipe" : "Vitrine : publications publiques seulement"} · mise à jour toutes les 10 s
        </span>
      </footer>
    </div>
  );
}

function sentence(t: WallTile) {
  if (t.kind === "WARMUP") return `s’échauffe, jour ${t.day ?? "?"}`;
  if (t.kind === "PROOF") return `a envoyé sa preuve d’écran, jour ${t.day ?? "?"}`;
  return `a publié sur ${NETWORK_LABELS[t.network] ?? t.network}`;
}

function Stat({ n, label, good }: { n: number; label: string; good?: boolean }) {
  return (
    <div className={`${styles.stat} ${good ? styles.good : ""}`}>
      <b>{count(n)}</b>
      <span>{label}</span>
    </div>
  );
}

function Phone({ tile: t, now, fresh }: { tile: WallTile; now: number; fresh: boolean }) {
  const pill = t.kind === "PUBLISHED" ? styles.pub : t.kind === "WARMUP" ? styles.ech : styles.prv;
  const hot = (t.viewsLastHour ?? 0) >= 1000;
  return (
    <article className={`${styles.phone} ${hot ? styles.hot : ""} ${fresh ? styles.fresh : ""}`}>
      <div className={styles.screen}>
        <span className={styles.notch} />
        <span className={`${styles.pill} ${pill}`}>{KIND_LABELS[t.kind]}</span>
        {t.kind === "PUBLISHED" && <Published t={t} />}
        {t.kind === "WARMUP" && <Warmup t={t} now={now} />}
        {t.kind === "PROOF" && <Proof t={t} />}
      </div>
    </article>
  );
}

function Who({ t, extra }: { t: WallTile; extra?: string }) {
  return (
    <>
      <div className={styles.who}>
        {flagOf(t.country)} {t.who}
      </div>
      <div className={styles.net}>
        {NETWORK_LABELS[t.network] ?? t.network}
        {extra ? ` · ${extra}` : ""}
      </div>
    </>
  );
}

function Published({ t }: { t: WallTile }) {
  const [a, b] = NETWORK_SHADES[t.network] ?? ["#8b74ff", "#16151d"];
  const [broken, setBroken] = useState(false);
  return (
    <>
      <div className={styles.backdrop} style={{ background: `linear-gradient(160deg, ${a}, ${b})` }} />
      {t.shotUrl && !broken && (
        // eslint-disable-next-line @next/next/no-img-element
        <img className={styles.shot} src={t.shotUrl} alt="" loading="lazy" onError={() => setBroken(true)} />
      )}
      <div className={styles.shade} />
      <div className={styles.info}>
        <div className={styles.views}>{count(t.views ?? 0)}</div>
        <div className={styles.up}>
          {t.viewsLastHour === null ? "vues" : `▲ ${count(t.viewsLastHour)} vues en 1 h`}
        </div>
        <Who t={t} />
        {t.label && <div className={styles.cap}>{t.label}</div>}
        {t.postUrl && (
          <a className={styles.open} href={t.postUrl} target="_blank" rel="noopener noreferrer">
            Voir la publication
          </a>
        )}
      </div>
    </>
  );
}

function Warmup({ t, now }: { t: WallTile; now: number }) {
  const spent = now - new Date(t.at).getTime();
  const left = SESSION_MS - spent;
  const done = Math.min(100, Math.max(0, (spent / SESSION_MS) * 100));
  return (
    <>
      <div className={styles.timer}>
        <div className={styles.ring} style={{ background: `conic-gradient(#ffb020 0 ${done}%, var(--wall-track) ${done}%)` }}>
          <div>{clock(left)}</div>
        </div>
        <div className={styles.small}>
          {left > 0 ? "temps restant" : "session terminée"}
          <br />fil « Pour toi »
        </div>
      </div>
      <div className={styles.info}>
        <Who t={t} extra={`jour ${t.day ?? "?"}`} />
        {t.label && <div className={styles.cap}>{t.label}</div>}
      </div>
    </>
  );
}

function Proof({ t }: { t: WallTile }) {
  const [url, setUrl] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!t.videoUrl) return;
    let made: string | null = null;
    liveWallApi.video(t.videoUrl).then(
      (b) => setUrl((made = URL.createObjectURL(b))),
      () => setGone(true),
    );
    return () => {
      if (made) URL.revokeObjectURL(made);
    };
  }, [t.videoUrl]);
  return (
    <>
      <div className={styles.backdrop} style={{ background: "#111" }} />
      {url ? (
        <video className={styles.shot} src={url} autoPlay muted loop playsInline />
      ) : (
        <div className={styles.timer}>
          <div className={styles.small}>{gone ? "Vidéo effacée" : "Chargement…"}</div>
        </div>
      )}
      <div className={styles.shade} />
      <div className={styles.info}>
        <Who t={t} extra={`jour ${t.day ?? "?"}`} />
        <div className={styles.cap}>Équipe seulement</div>
      </div>
    </>
  );
}
