"use client";

import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { countriesApi } from "@/lib/api";
import { count } from "@/lib/format";
import { countryName, useAllowedCountries } from "../country-select";
import {
  CAMERA,
  CITIES,
  type City,
  FAR,
  FEED,
  FOCUS,
  gainOf,
  type Level,
  MIDDLE,
  PICTURES,
  type Post,
  ZOOM_SIZE,
} from "./data";
import s from "./home-map.module.css";

// The two drawings, loaded once per page after the text is on screen.
const drawings: Record<string, Promise<string> | undefined> = {};
function drawing(name: string) {
  drawings[name] ??= fetch(`/carte/${name}.svg`).then((r) => (r.ok ? r.text() : ""));
  return drawings[name].catch(() => "");
}

const LEVELS: [Level, string][] = [
  ["af", "Afrique"],
  ["wa", "Afrique de l’Ouest"],
  ["tg", "Togo"],
];

type Mode = "live" | `city:${string}` | `pays:${string}`;

/** Whether to play the zoom and the live feed (not on "reduce motion" or data saving). */
function calm() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return true;
  const c = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } })
    .connection;
  return !!c?.saveData || /(^|-)2g$/.test(c?.effectiveType ?? "");
}

/**
 * The home page's first screen: a map that zooms from Africa to the open
 * countries, the Togo cities with sample posts, and a live feed beside it.
 * Countries light up as the back-office opens them.
 */
export function HomeMap({
  title,
  intro,
  actions,
  className = "",
}: {
  title: ReactNode;
  intro: ReactNode;
  actions: ReactNode;
  className?: string;
}) {
  const open = useAllowedCountries();
  const [soon, setSoon] = useState<string[]>([]);
  const [level, setLevel] = useState<Level>("af");
  const [mode, setMode] = useState<Mode>("live");
  const [tick, setTick] = useState(0);
  // Labels hide while the camera moves, so they never point at the wrong place.
  const [moving, setMoving] = useState(false);
  const shown = useRef<Level>("af");
  const [size, setSize] = useState({ w: 0, h: 0, wide: true });
  const [maps, setMaps] = useState({ africa: "", zoom: "" });
  const stage = useRef<HTMLDivElement>(null);
  const africa = useRef<HTMLDivElement>(null);
  const zoom = useRef<HTMLDivElement>(null);
  const started = useRef(false);

  const togo = !!open?.includes("TG");

  useEffect(() => {
    countriesApi.coming().then(setSoon, () => setSoon([]));
    Promise.all([drawing("afrique"), drawing("togo-zoom")]).then(([a, z]) =>
      setMaps({ africa: a, zoom: z }),
    );
  }, []);

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () =>
      setSize({ w: el.clientWidth, h: el.clientHeight, wide: window.innerWidth >= 900 });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The zoom, once the open countries are known, then the feed.
  useEffect(() => {
    if (!open || started.current) return;
    started.current = true;
    const last: Level = togo ? "tg" : "wa";
    if (calm()) {
      const t = setTimeout(() => setLevel(last), 0);
      return () => clearTimeout(t);
    }
    const timers = [
      setTimeout(() => setLevel("wa"), 1200),
      togo ? setTimeout(() => setLevel("tg"), 3600) : 0,
    ];
    let feed = 0;
    if (togo) {
      timers.push(
        setTimeout(() => {
          feed = window.setInterval(() => {
            if (!document.hidden) setTick((t) => t + 1);
          }, 3200);
        }, 5200),
      );
    }
    return () => {
      timers.forEach((t) => t && clearTimeout(t));
      clearInterval(feed);
    };
  }, [open, togo]);

  // Colours of the countries: open, soon, or neither.
  useEffect(() => {
    const paint = (root: HTMLElement | null, prefix: string) =>
      root?.querySelectorAll("path").forEach((p) => {
        const code = p.id.slice(prefix.length);
        p.dataset.s = open?.includes(code) ? "open" : soon.includes(code) ? "soon" : "";
      });
    paint(africa.current, "");
    paint(zoom.current, "z");
  }, [open, soon, maps]);

  const view = useMemo(() => {
    const area = size.wide
      ? { x: size.w * 0.42, y: 56, w: size.w * 0.58, h: size.h - 56 }
      : { x: 0, y: 48, w: size.w, h: size.h - 48 };
    const k = Math.max(0.01, Math.min(area.w / FOCUS.w, area.h / FOCUS.h));
    return {
      k,
      ox: area.x + (area.w - FOCUS.w * k) / 2 - FOCUS.x * k,
      oy: area.y + (area.h - FOCUS.h * k) / 2 - FOCUS.y * k,
    };
  }, [size]);

  useEffect(() => {
    if (shown.current === level) return;
    shown.current = level;
    const start = setTimeout(() => setMoving(true), 0);
    const end = setTimeout(() => setMoving(false), calm() ? 0 : 1700);
    return () => {
      clearTimeout(start);
      clearTimeout(end);
    };
  }, [level]);

  const [tx, ty, sc] = CAMERA[level];
  // Cities are placed in the "tg" frame already.
  const onScreen = (x: number, y: number) => [view.ox + view.k * x, view.oy + view.k * y];
  const atTogo = level === "tg" && togo;

  // Newest first, four at a time.
  const feed = useMemo(
    () => Array.from({ length: 4 }, (_, i) => FEED[(tick + 3 - i + FEED.length * 10) % FEED.length]),
    [tick],
  );
  const now = feed[0];

  const labels = useMemo(() => {
    const used: [number, number][] = [];
    return (open ?? [])
      .filter((c) => MIDDLE[c])
      .map((c) => {
        const [x, y] = MIDDLE[c];
        const X = view.ox + view.k * (tx + sc * x);
        let Y = view.oy + view.k * (ty + sc * y);
        while (used.some(([u, v]) => Math.abs(u - X) < 120 && Math.abs(v - Y) < 34)) Y -= 38;
        used.push([X, Y]);
        return { c, X, Y };
      });
  }, [open, view, tx, ty, sc]);

  const pickCountry = (c: string) => {
    if (c === "TG") {
      setLevel("tg");
      setMode("live");
    } else {
      setLevel(FAR.includes(c) ? "af" : "wa");
      setMode(`pays:${c}`);
    }
  };

  const panel = (
    <Panel
      mode={mode}
      togo={togo}
      feed={feed}
      onBack={() => {
        setMode("live");
        if (togo) setLevel("tg");
      }}
    />
  );

  return (
    <section className={`${s.hero} ${className}`} aria-label="Viewzo sur la carte">
      <div className={s.stage} ref={stage}>
        <div
          className={s.cam}
          style={{
            transform: `translate(${view.ox + view.k * tx}px,${view.oy + view.k * ty}px) scale(${view.k * sc})`,
            opacity: atTogo ? 0 : 1,
            transitionDelay: atTogo ? "0s, 2s" : "0s",
          }}
        >
          <div
            ref={africa}
            className={s.africa}
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: maps.africa }}
          />
        </div>
        <div
          ref={zoom}
          className={s.zoom}
          aria-hidden="true"
          style={{
            transform: `translate(${view.ox + ZOOM_SIZE.x * view.k}px,${view.oy + ZOOM_SIZE.y * view.k}px) scale(${view.k})`,
            opacity: atTogo ? 1 : 0,
            transitionDelay: atTogo ? "1.4s" : "0s",
          }}
          dangerouslySetInnerHTML={{ __html: maps.zoom }}
        />

        <div className={s.levels} role="group" aria-label="Zoom de la carte">
          {LEVELS.filter(([l]) => l !== "tg" || togo).map(([l, name]) => (
            <button key={l} type="button" aria-pressed={level === l} onClick={() => setLevel(l)}>
              {name}
            </button>
          ))}
        </div>
        <p className={s.legend} style={{ opacity: atTogo ? 0 : 1 }}>
          <span className={s.keyOpen}>Ouvert</span>
          <span className={s.keySoon}>Bientôt</span>
        </p>

        {labels.map(({ c, X, Y }) => (
          <button
            key={c}
            type="button"
            className={s.country}
            style={{ left: X, top: Y, opacity: atTogo || moving ? 0 : 1, visibility: atTogo ? "hidden" : undefined }}
            onClick={() => pickCountry(c)}
          >
            {countryName(c)} · ouvert
          </button>
        ))}

        {togo &&
          CITIES.map((c) => {
            const [x, y] = onScreen(c.x, c.y);
            const on = mode === `city:${c.key}`;
            return (
              <button
                key={c.key}
                type="button"
                className={`${s.city} ${c.left ? s.left : ""}`}
                aria-pressed={on}
                style={{ left: x, top: y, opacity: atTogo && !moving ? 1 : 0, visibility: atTogo ? undefined : "hidden" }}
                onClick={() => {
                  setMode(`city:${c.key}`);
                  setLevel("tg");
                }}
              >
                <i className={now.city.key === c.key && mode === "live" ? s.hot : undefined} />
                <span>
                  {c.name} · {c.creators}
                </span>
              </button>
            );
          })}

        {atTogo && !moving && mode === "live" && <Bubble city={now.city} post={now.post} at={onScreen(now.city.x, now.city.y)} width={size.w} />}
      </div>

      <div className={s.col}>
        <div className={s.title}>{title}</div>
        <div className={s.side}>
          {intro}
          {actions}
          <div className={s.wide}>{panel}</div>
        </div>
      </div>
      <div className={s.narrow}>{panel}</div>
    </section>
  );
}

function Bubble({ city, post, at, width }: { city: City; post: Post; at: number[]; width: number }) {
  const [x, y] = at;
  const left = Math.max(8, Math.min(x + (city.left ? -236 : 24), width - 236));
  return (
    <div className={s.bubble} style={{ left, top: y - 64 }} key={post.who + city.key}>
      <span className={s.avatar} style={{ background: post.tint }}>
        {post.initials}
      </span>
      <div>
        <b>
          {post.who} · {city.name}
        </b>
        <small>+{count(gainOf(post))} F · exemple</small>
      </div>
    </div>
  );
}

function Panel({
  mode,
  togo,
  feed,
  onBack,
}: {
  mode: Mode;
  togo: boolean;
  feed: { city: City; post: Post }[];
  onBack: () => void;
}) {
  if (mode.startsWith("pays:")) {
    const c = mode.slice(5);
    return (
      <div className={s.panel} aria-live="polite">
        <header>
          <b>{countryName(c)}</b>
          <span className={s.new}>Vient d’ouvrir</span>
        </header>
        <p>Les premiers créateurs s’inscrivent. Leurs posts apparaîtront ici dès les premières campagnes.</p>
        {togo && (
          <button type="button" className={s.back} onClick={onBack}>
            ← Revenir au Togo
          </button>
        )}
      </div>
    );
  }
  if (mode.startsWith("city:")) {
    const city = CITIES.find((c) => `city:${c.key}` === mode)!;
    return (
      <div className={s.panel} aria-live="polite">
        <header>
          <b>{city.name}</b>
          <small>{city.creators} créateurs actifs</small>
          <span className={s.sample}>Exemples</span>
        </header>
        {city.posts.map((p) => (
          <div key={p.who} className={s.post}>
            <span className={s.picture} style={{ background: PICTURES[p.picture] }} />
            <div>
              <b>{p.who}</b>
              <small>
                {p.network} · {p.likes} j’aime · {count(p.views)}&nbsp;vues vérifiées
              </small>
            </div>
            <strong>+{count(gainOf(p))}&nbsp;F</strong>
          </div>
        ))}
        <button type="button" className={s.back} onClick={onBack}>
          ← Tout le fil en direct
        </button>
      </div>
    );
  }
  if (!togo) return null;
  return (
    <div className={s.panel}>
      <header>
        <i className={s.dot} />
        Au Togo, en ce moment
        <span className={s.sample}>Exemples</span>
      </header>
      <ul className={s.feed}>
        {feed.map(({ city, post }, i) => (
          <li key={`${post.who}-${city.key}-${i === 0 ? "now" : i}`} className={i === 0 ? s.now : undefined}>
            <span className={s.avatar} style={{ background: post.tint }}>
              {post.initials}
            </span>
            <div>
              <b>{post.who}</b>{" "}
              <small>
                {city.name} · {post.network} · vient de passer {count(post.views)}&nbsp;vues vérifiées
              </small>
            </div>
            <strong>+{count(gainOf(post))}&nbsp;F</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}
