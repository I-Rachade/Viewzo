"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ReactNode, useEffect, useState } from "react";
import { CAN_PAY, StaffOverview } from "@/lib/api";
import { isLegalPath, LEGAL_LINKS } from "@/lib/legal";
import { Logo } from "../logo";
import { OAUTH_CONNECTIONS } from "./features";
import { Icon, IconName } from "./icons";
import { webLink } from "./links";
import { Mode, useSession } from "./session";
import { TermsGate } from "./terms-gate";

// The way in: the landing page and the sign-in flow, from edge to edge.
const ENTRY = ["/", "/login", "/inscription", "/mot-de-passe-oublie"];
// Shown without the menu, in their own narrow column.
const ALONE = ["/compte-supprime"];
// Open even before the terms are accepted: refusing them must not lock
// people out of their data and of the deletion.
const PROFILE_PAGE = "/profil";
const HELP_PAGE = "/aide";
// Logged in, but in the sign-in look: the phone a creator must add.
const PHONE_PAGE = "/telephone";
// The public Marché and the shops: their own full-width frame, logged in or not.
const isMarket = (path: string) =>
  path === "/marche" || path.startsWith("/marche/") || path.startsWith("/b/");

// A campaign report sent to someone, who may have no account.
const SHARED_REPORT = "/rapport";
// Anyone checks a pay receipt seen on a status, with or without an account.
const RECEIPT_CHECK = "/verifier";

interface Item {
  href: string;
  label: string;
  // Label in the phone tab bar, where space is short.
  short?: string;
  icon: IconName;
  count?: number;
  // Also active on these path prefixes.
  match?: string[];
}

const CONNECTIONS: Item = {
  href: "/connexions",
  label: "Comptes connectés",
  short: "Connexions",
  icon: "link",
};

const HOME: Item = { href: "/dashboard", label: "Accueil", icon: "home" };
const WALLET: Item = {
  href: "/portefeuille",
  label: "Portefeuille",
  icon: "wallet",
  match: ["/payments/"],
};

// Module VIDEO_STUDIO, for both sides.
const STUDIO: Item = { href: "/studio", label: "Studio vidéo", short: "Studio", icon: "play" };

const BRAND_MISSIONS: Item = {
  href: "/comptes-marque",
  label: "Comptes marque",
  short: "Marques",
  icon: "shield",
  match: ["/comptes-marque/"],
};

function itemsFor(mode: Mode, live: boolean, market: boolean, studio: boolean, brand = false): Item[] {
  return mode === "ADVERTISER"
    ? [
        HOME,
        {
          href: "/campaigns",
          label: "Campagnes",
          icon: "megaphone",
          match: ["/campaigns/"],
        },
        // Module COMPTES_MARQUE: accounts run for the brand by creators.
        ...(brand
          ? [
              {
                href: "/comptes-marque/commandes",
                label: "Comptes marque",
                short: "Comptes",
                icon: "at",
                match: ["/comptes-marque/commandes/", "/comptes-marque/commander", "/comptes-marque/facture/"],
              } satisfies Item,
            ]
          : []),
        ...(market
          ? [
              {
                href: "/boutique",
                label: "Ma boutique",
                short: "Boutique",
                icon: "shop",
                match: ["/boutique/"],
              } satisfies Item,
            ]
          : []),
        // Only while the team has switched the module on.
        ...(live
          ? [
              {
                href: "/live",
                label: "Ventes en live",
                short: "Lives",
                icon: "live",
                match: ["/live/"],
              } satisfies Item,
            ]
          : []),
        ...(studio ? [STUDIO] : []),
        WALLET,
      ]
    : [
        HOME,
        { href: "/taches", label: "Tâches", icon: "megaphone" },
        {
          href: "/publications",
          label: "Mes publications",
          short: "Publications",
          icon: "list",
        },
        {
          href: "/comptes",
          label: "Mes comptes",
          short: "Comptes",
          icon: "at",
          match: ["/competences"],
        },
        ...(OAUTH_CONNECTIONS ? [CONNECTIONS] : []),
        ...(brand ? [BRAND_MISSIONS] : []),
        ...(live
          ? [
              {
                href: "/lives",
                label: "Lives de vente",
                short: "Lives",
                icon: "live",
                match: ["/lives/"],
              } satisfies Item,
            ]
          : []),
        ...(studio ? [STUDIO] : []),
        {
          ...WALLET,
          short: "Gains",
          match: ["/portefeuille/", "/payments/", "/identite"],
        },
      ];
}

// The four places on a phone's bottom bar, the profile being the fifth.
const TABS: Record<Mode, string[]> = {
  CREATOR: ["/dashboard", "/taches", "/publications", "/portefeuille"],
  ADVERTISER: ["/dashboard", "/campaigns", "/boutique", "/portefeuille"],
};

const inStaff = (path: string) =>
  path === "/staff" || path.startsWith("/staff/");

const STAFF_TABS = [
  "/staff",
  "/staff/publications",
  "/staff/comptes",
  "/staff/litiges",
  "/staff/utilisateurs",
];

/** The menu of the back-office. Each member sees what their role opens. */
function staffMenu(
  staff: StaffOverview | null,
  live: boolean,
  market: boolean,
  brand = false,
): { title?: string; items: Item[] }[] {
  const role = staff?.me.staffRole;
  const pays = !!role && CAN_PAY.includes(role);
  const admin = role === "SUPER_ADMIN";
  const when = (shown: boolean, item: Item) => (shown ? [item] : []);
  return [
    {
      items: [
        {
          href: "/staff",
          label: "Vue d’ensemble",
          short: "Aperçu",
          icon: "home",
        },
      ],
    },
    {
      title: "À traiter",
      items: [
        {
          href: "/staff/publications",
          label: "Publications",
          icon: "list",
          count: staff?.assignments,
          match: ["/staff/publications/"],
        },
        {
          href: "/staff/comptes",
          label: "Comptes réseaux",
          short: "Comptes",
          icon: "at",
          count: staff?.accounts,
        },
        ...when(brand, {
          href: "/staff/comptes-marque",
          label: "Comptes marque",
          short: "Marques",
          icon: "shield",
        }),
        // Orders paid by brands, to check before creators see them.
        ...when(brand, {
          href: "/staff/comptes-marque/commandes",
          label: "Commandes de comptes",
          short: "Commandes",
          icon: "card",
        }),
        // Creators contesting a refusal: a second member settles.
        ...when(brand, {
          href: "/staff/comptes-marque/contestations",
          label: "Contestations",
          icon: "list",
        }),
        {
          href: "/staff/identites",
          label: "Identités",
          icon: "shield",
          count: staff?.identity,
        },
        {
          href: "/staff/campagnes",
          label: "Campagnes",
          icon: "megaphone",
          count: staff?.campaigns,
        },
        {
          href: "/staff/litiges",
          label: "Litiges",
          icon: "alert",
          count: staff?.disputes,
        },
        ...when(pays, {
          href: "/staff/retraits",
          label: "Retraits",
          icon: "card",
          count: staff?.withdrawals,
        }),
      ],
    },
    {
      title: "Suivre",
      items: [
        {
          href: "/staff/mur",
          label: "Mur en direct",
          short: "Mur",
          icon: "live",
        },
        {
          href: "/staff/utilisateurs",
          label: "Utilisateurs",
          short: "Personnes",
          icon: "users",
          match: ["/staff/createurs/"],
        },
        ...when(live, {
          href: "/staff/lives",
          label: "Lives TikTok",
          icon: "live",
        }),
        ...when(market, {
          href: "/staff/marche",
          label: "Marché",
          icon: "shop",
        }),
        ...when(pays, {
          href: "/staff/finances",
          label: "Finances",
          icon: "chart",
        }),
      ],
    },
    ...(admin
      ? [
          {
            title: "Régler",
            items: [
              {
                href: "/staff/equipe",
                label: "Équipe et rôles",
                icon: "users",
              },
              {
                href: "/staff/reglages",
                label: "Pays, modules et IA",
                icon: "globe",
              },
              {
                href: "/staff/apprentissage",
                label: "Apprentissage",
                icon: "trend",
              },
              { href: "/staff/journal", label: "Journal", icon: "file" },
            ] satisfies Item[],
          },
        ]
      : []),
  ];
}

/**
 * The frame around every logged-in page: a side menu on wide screens, a
 * drawer and a bottom tab bar on phones.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const {
    user,
    mode,
    setMode,
    unread,
    todo,
    staff,
    modules,
    logout,
    updateUser,
  } = useSession();
  const [open, setOpen] = useState(false);
  // Creators signed up by e-mail add a phone before anything else.
  const blocked =
    !!user?.phoneRequired && mode === "CREATOR" && pathname !== PROFILE_PAGE;
  // === false: an API from before the terms does not say.
  const asksTerms = user?.termsAccepted === false && pathname !== PROFILE_PAGE;
  // Its own frame, signed in or not.
  const framed =
    isMarket(pathname) || isLegalPath(pathname) || pathname === SHARED_REPORT ||
    pathname === RECEIPT_CHECK;

  useEffect(() => {
    if (
      blocked &&
      !ENTRY.includes(pathname) &&
      !framed &&
      pathname !== HELP_PAGE &&
      pathname !== PHONE_PAGE
    ) {
      router.replace(PHONE_PAGE);
    }
  }, [blocked, framed, pathname, router]);

  if (framed) return <>{children}</>;
  if (ENTRY.includes(pathname) || pathname === PHONE_PAGE) {
    return <main>{children}</main>;
  }
  if (ALONE.includes(pathname)) {
    return <main className="container">{children}</main>;
  }
  // Visitors: the help and the lost page bring their own bar on top.
  if (!user) return <main>{children}</main>;
  // On the way to the phone page.
  if (blocked && pathname !== HELP_PAGE) return null;

  const types = new Set(user.profiles.map((p) => p.type));
  const liveOn = modules.includes("LIVE_SALES");
  const marketOn = modules.includes("MARKETPLACE");
  const studioOn = modules.includes("VIDEO_STUDIO");
  const waiting = (href: string) =>
    todo.filter((t) => {
      const page = webLink(t.link)?.split("?")[0];
      return (
        t.side === mode && (page === href || page?.startsWith(`${href}/`))
      );
    }).length;
  const brandOn = modules.includes("COMPTES_MARQUE");
  const main = itemsFor(mode, liveOn, marketOn, studioOn, brandOn).map((item) => ({
    ...item,
    count: waiting(item.href),
  }));
  const profile: Item = {
    href: PROFILE_PAGE,
    label: "Mon profil",
    short: "Profil",
    icon: "user",
  };
  const foot: Item[] = [
    {
      href: "/notifications",
      label: "Notifications",
      icon: "bell",
      count: unread,
    },
    { href: HELP_PAGE, label: "Aide", icon: "help" },
    profile,
  ];
  const atWork = user.isStaff && inStaff(pathname);
  const waitingStaff = staff
    ? staff.assignments +
      staff.accounts +
      staff.identity +
      staff.campaigns +
      staff.disputes +
      (CAN_PAY.includes(staff.me.staffRole) ? staff.withdrawals : 0)
    : 0;

  const isActive = (item: Item) =>
    pathname === item.href ||
    !!item.match?.some((m) => pathname.startsWith(m));

  const groups = atWork ? staffMenu(staff, liveOn, marketOn, brandOn) : [];
  const tabs = atWork
    ? groups.flatMap((g) => g.items).filter((i) => STAFF_TABS.includes(i.href))
    : [...main.filter((item) => TABS[mode].includes(item.href)), profile];

  const link = (item: Item) => (
    <Link
      key={item.href}
      href={item.href}
      className={`nav-item${isActive(item) ? " active" : ""}`}
      aria-current={isActive(item) ? "page" : undefined}
      onClick={() => setOpen(false)}
    >
      <Icon name={item.icon} />
      <span>{item.label}</span>
      {!!item.count && <span className="count">{item.count}</span>}
    </Link>
  );

  function signOut() {
    logout();
    router.replace("/login");
  }

  const initials = user.firstName
    ? user.firstName.slice(0, 1).toUpperCase()
    : (user.email ?? "V").slice(0, 2).toUpperCase();

  return (
    <div className="shell">
      <aside className={`sidebar${open ? " open" : ""}`}>
        <Link
          href={atWork ? "/staff" : "/dashboard"}
          className="sidebar-brand"
          onClick={() => setOpen(false)}
        >
          <Logo size={30} />
          Viewzo
        </Link>
        {atWork ? (
          groups.map((g, i) => (
            <nav
              key={g.title ?? i}
              className="nav-group"
              aria-label={g.title ?? "Back-office"}
            >
              {g.title && <p className="nav-title">{g.title}</p>}
              {g.items.map(link)}
            </nav>
          ))
        ) : (
          <>
            {types.has("CREATOR") && types.has("ADVERTISER") && (
              <div
                className="mode-switch"
                role="group"
                aria-label="Profil affiché"
              >
                {(["CREATOR", "ADVERTISER"] as Mode[]).map((m) => (
                  <button
                    key={m}
                    className={mode === m ? "on" : ""}
                    aria-pressed={mode === m}
                    onClick={() => setMode(m)}
                  >
                    {m === "CREATOR" ? "Créateur" : "Annonceur"}
                  </button>
                ))}
              </div>
            )}
            <nav className="nav-group" aria-label="Menu">
              {main.map(link)}
              {user.isStaff &&
                link({
                  href: "/staff",
                  label: "Back-office",
                  icon: "shield",
                  count: waitingStaff,
                })}
            </nav>
          </>
        )}
        <nav className="nav-group foot" aria-label="Mon compte">
          {atWork
            ? link({ href: "/dashboard", label: "Mon espace", icon: "back" })
            : foot.map(link)}
        <button className="nav-item logout" onClick={signOut}>
          <Icon name="logout" />
          <span>Se déconnecter</span>
        </button>
        </nav>
        <p className="sidebar-legal">
          {LEGAL_LINKS.map((l) => (
            <Link key={l.href} href={l.href}>
              {l.label}
            </Link>
          ))}
        </p>
      </aside>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}

      <div className="shell-main">
        <header className="topbar">
          <button
            className="icon-button menu-button"
            aria-label="Ouvrir le menu"
            aria-expanded={open}
            onClick={() => setOpen(true)}
          >
            <Icon name="menu" />
          </button>
          <Link href="/dashboard" className="topbar-brand">
            <Logo size={26} />
            Viewzo
          </Link>
          <span className="spacer" />
          <Link
            href="/notifications"
            className="icon-button bell"
            aria-label={`Notifications${unread ? ` (${unread} non lues)` : ""}`}
          >
            <Icon name="bell" />
            {unread > 0 && (
              <span className="dot">{unread > 9 ? "9+" : unread}</span>
            )}
          </Link>
          <Link
            href={PROFILE_PAGE}
            className="avatar"
            aria-label="Mon profil et sécurité"
          >
            {initials}
          </Link>
        </header>
        <main className="container">
          {asksTerms ? <TermsGate onAccepted={updateUser} /> : children}
        </main>
      </div>

      <nav
        className="tabbar"
        aria-label="Menu principal"
        style={{ gridTemplateColumns: `repeat(${tabs.length}, 1fr)` }}
      >
        {tabs.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className={isActive(item) ? "active" : ""}
            aria-current={isActive(item) ? "page" : undefined}
          >
            <Icon name={item.icon} size={22} />
            <span>{item.short ?? item.label}</span>
            {!!item.count && (
              <span className="dot">{item.count > 9 ? "9+" : item.count}</span>
            )}
          </Link>
        ))}
      </nav>
    </div>
  );
}
