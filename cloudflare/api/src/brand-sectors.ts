// Sectors of the brands (Comptes Marque, phase 1, step 6). The brand picks
// its sector when it orders: the 16 refused sectors stop the order at once,
// the licensed ones give their licence number for the team to check, and
// beer waits for the TikTok test and the lawyer. The team can still refuse
// any brand, with a written reason, when it reviews the order.

export type SectorDecision = "REFUSED" | "LICENSED" | "ON_HOLD" | "ALLOWED";

export interface Sector {
  key: string;
  label: string;
  decision: SectorDecision;
  /** Why, as the public charter says it. */
  why: string;
}

export const SECTORS: Sector[] = [
  { key: "BETTING", label: "Paris sportifs, casinos, loteries privées", decision: "REFUSED", why: "règles des réseaux, risque d’addiction, lois locales" },
  { key: "CRYPTO", label: "Crypto-monnaies, trading, « doubler son argent »", decision: "REFUSED", why: "arnaques fréquentes, règles de la BCEAO" },
  { key: "PYRAMID", label: "Schémas de parrainage pyramidaux, gains garantis", decision: "REFUSED", why: "escroquerie" },
  { key: "MEDICINE", label: "Médicaments, compléments « miracles », soins sans autorisation", decision: "REFUSED", why: "santé publique" },
  { key: "SKIN_LIGHTENING", label: "Produits pour éclaircir la peau", decision: "REFUSED", why: "santé publique, règles des réseaux" },
  { key: "SLIMMING", label: "Produits et cures pour maigrir", decision: "REFUSED", why: "santé publique, règles des réseaux" },
  { key: "INFANT_FORMULA", label: "Laits et aliments pour nourrissons", decision: "REFUSED", why: "code international sur les substituts du lait maternel, lois locales" },
  { key: "OCCULT", label: "Marabouts, voyance, guérisseurs payants", decision: "REFUSED", why: "escroquerie, règles des réseaux" },
  { key: "SPIRITS_TOBACCO", label: "Alcool fort, tabac, cigarette électronique", decision: "REFUSED", why: "lois sur la publicité" },
  { key: "WEAPONS", label: "Armes, munitions", decision: "REFUSED", why: "règles des réseaux" },
  { key: "POLITICS", label: "Partis politiques, candidats, causes électorales", decision: "REFUSED", why: "TikTok interdit la publicité politique" },
  { key: "RELIGION", label: "Religion et prosélytisme payant", decision: "REFUSED", why: "tensions, règles des réseaux" },
  { key: "ADULT", label: "Contenus pour adultes, rencontres payantes", decision: "REFUSED", why: "règles des réseaux, protection des mineurs" },
  { key: "QUICK_LOANS", label: "Prêts rapides non agréés", decision: "REFUSED", why: "protection des consommateurs" },
  { key: "FAKE_PAPERS", label: "Faux diplômes, visas, emplois à l’étranger contre paiement", decision: "REFUSED", why: "escroquerie" },
  { key: "COUNTERFEIT", label: "Produits contrefaits", decision: "REFUSED", why: "droit des marques" },
  { key: "FINANCE", label: "Banques et assurances agréées, microfinance agréée", decision: "LICENSED", why: "preuve d’agrément demandée" },
  { key: "BEER", label: "Bière et alcool léger", decision: "ON_HOLD", why: "TikTok limite fortement l’alcool : décision après le test et l’avis du juriste" },
  { key: "FOOD", label: "Alimentation, boissons sans alcool, restaurants", decision: "ALLOWED", why: "" },
  { key: "FASHION", label: "Mode, beauté (hors éclaircissants), accessoires", decision: "ALLOWED", why: "" },
  { key: "TELECOM", label: "Téléphonie, internet, électronique", decision: "ALLOWED", why: "" },
  { key: "RETAIL", label: "Commerce, supermarchés, boutiques", decision: "ALLOWED", why: "" },
  { key: "SERVICES", label: "Services, transport, immobilier, énergie", decision: "ALLOWED", why: "" },
  { key: "EDUCATION", label: "Éducation, formation agréée", decision: "ALLOWED", why: "" },
  { key: "EVENTS", label: "Événements, culture, loisirs", decision: "ALLOWED", why: "" },
  { key: "OTHER", label: "Autre secteur (l’équipe le vérifie)", decision: "ALLOWED", why: "" },
];

export const sectorOf = (key: string | null | undefined) => SECTORS.find((s) => s.key === key) ?? null;

/** Why an order in this sector cannot go on, or null when it can. */
export function sectorProblem(key: string, licenseNumber: string | null | undefined): string | null {
  const s = sectorOf(key);
  if (!s) return "Choisis le secteur de la marque";
  if (s.decision === "REFUSED") return `Viewzo refuse ce secteur (${s.label}) : ${s.why}.`;
  if (s.decision === "ON_HOLD") return `Ce secteur (${s.label}) attend l’avis du juriste : il n’est pas encore ouvert.`;
  if (s.decision === "LICENSED" && !(licenseNumber ?? "").trim()) {
    return "Ce secteur demande ton numéro d’agrément : l’équipe le vérifie avant de valider la commande.";
  }
  return null;
}

/** The public list, for the charter page and the order form. */
export const publicSectors = () => SECTORS.map(({ key, label, decision, why }) => ({ key, label, decision, why }));

// Phase 1, step 10: the public charter, as Rachade validated it.
export const BRAND_CHARTER = [
  { title: "Des comptes déclarés", text: "Chaque compte tenu par un créateur pour une marque porte la mention « Partenaire de [marque] ». Le public sait qui parle." },
  { title: "De la publicité signalée", text: "Chaque publication payée porte la mention publicitaire du réseau (« contenu de marque », « partenariat rémunéré » ou mention dans la légende). Toute vidéo faite par IA porte l’étiquette IA, et Viewzo le vérifie." },
  { title: "Pas de faux engagement", text: "Viewzo ne vend ni j’aime, ni abonnés, ni vues, ni commentaires. Aucun compte du réseau Viewzo ne commente ni n’aime les publications d’un autre pour gonfler ses chiffres." },
  { title: "De vraies personnes, à la main", text: "Chaque compte est tenu par un créateur vérifié, qui publie lui-même, à la main. Aucun robot." },
  { title: "Des vues vérifiées", text: "Toutes les vues qui comptent dans un prix ou une paie sont contrôlées par Viewzo : captures, lecture automatique quand le réseau le permet, contrôle de fraude." },
  { title: "Une paie claire", text: "Le créateur voit ce qu’il gagnera avant d’accepter. Il est payé en Mobile Money, depuis un budget que la marque a déposé avant le début." },
  { title: "Le créateur est protégé", text: "Les comptes marque sont séparés de ses comptes personnels. Si un compte est bloqué sans faute de sa part, il garde la paie des publications faites et de la création du compte. Il peut contester une décision dans les 7 jours : une autre personne de l’équipe tranche." },
  { title: "Des secteurs refusés", text: "Viewzo refuse les paris, la crypto, les médicaments sans autorisation, la politique et les autres secteurs de la liste ci-dessous." },
  { title: "Des règles respectées", text: "Viewzo suit les règles de TikTok, Instagram, Facebook et WhatsApp, et les relit tous les 3 mois avec un juriste. Si une règle change, Viewzo adapte le service." },
  { title: "Une garantie écrite", text: "Si un compte faiblit par sa faute, Viewzo le remplace sans frais, selon des critères publics. Chaque décision est expliquée." },
];
