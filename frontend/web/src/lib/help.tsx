import Link from "next/link";
import { ReactNode } from "react";

export interface Question {
  id: string;
  title: string;
  answer: ReactNode;
  // Other words people type for it.
  words: string;
  for: "CREATOR" | "ADVERTISER" | "ALL";
  // Also asked on the landing page.
  home?: boolean;
}

/**
 * The answers of /aide and of the landing page. The rules behind them live in
 * cloudflare/api (earnings.ts, creators.ts, captures.ts, pricing.ts) and in
 * /conditions: change them together.
 */
export const QUESTIONS: Question[] = [
  {
    id: "paiement",
    title: "Quand suis-je payé ?",
    answer:
      "Les gains d’un mois deviennent disponibles le 1er du mois suivant. Tu les retires vers ton Mobile Money, dès le minimum affiché dans ton portefeuille. Ton premier retrait demande une identité vérifiée.",
    words: "argent retrait retirer gains mobile money paie salaire arrive reçu versement",
    for: "CREATOR",
    home: true,
  },
  {
    id: "refus",
    title: "Que se passe-t-il si ma publication est refusée ?",
    answer: (
      <>
        Le motif est écrit sur la publication, dans{" "}
        <Link href="/publications">Mes publications</Link>. Si elle est à
        corriger, tu corriges et tu renvoies. Une publication refusée n’est pas
        payée, mais tu peux contester la décision une fois : l’équipe regarde à
        nouveau et te répond.
      </>
    ),
    words: "refusé rejetée motif contester litige corriger erreur pourquoi",
    for: "CREATOR",
    home: true,
  },
  {
    id: "vues",
    title: "Comment Viewzo vérifie les vues ?",
    answer:
      "Avec tes captures d’écran et, quand le réseau le permet, avec ses propres chiffres. L’équipe contrôle chaque publication. Les vues achetées, automatiques ou échangées ne comptent pas.",
    words: "vérifier contrôle fraude triche fausses vues",
    for: "ALL",
    home: true,
  },
  {
    id: "minimum",
    title: "Combien de vues faut-il ?",
    answer:
      "500 vues vérifiées par publication. En dessous, elle ne rapporte rien. Au-dessus, toutes les vues comptent, dans la limite du budget de la campagne.",
    words: "minimum seuil 500 vues combien",
    for: "CREATOR",
  },
  {
    id: "capture",
    title: "Comment faire une bonne capture ?",
    answer:
      "Prends l’écran entier : ta publication, le nom de ton compte et le nombre de vues doivent se lire sans zoom. Ne coupe rien et ne modifie pas l’image. Pour TikTok, Instagram et les autres réseaux, envoie une capture 1 heure, 1 jour, 7 jours et 30 jours après la publication. Pour un statut WhatsApp : au départ, après 12 heures et juste avant 24 heures.",
    words: "capture écran screenshot photo preuve image quand envoyer",
    for: "CREATOR",
  },
  {
    id: "compte",
    title: "Mon compte est-il assez grand ?",
    answer:
      "Il faut 1 000 abonnés sur un réseau, ou 300 vues par statut en moyenne sur WhatsApp. Un seul compte suffit. L’équipe le vérifie sous 48 heures.",
    words: "abonnés followers petit compte éligible 1000 whatsapp statut",
    for: "CREATOR",
  },
  {
    id: "code",
    title: "Où mettre le code dans ma bio ?",
    answer: (
      <>
        Le code est sur la carte de ton compte, dans{" "}
        <Link href="/comptes">Mes comptes</Link>. Ouvre ton profil sur le
        réseau, appuie sur « Modifier le profil », puis colle le code dans la
        bio. Tu peux l’enlever dès que le compte est vérifié.
      </>
    ),
    words: "code bio vérification compte tiktok instagram vz",
    for: "CREATOR",
  },
  {
    id: "identite",
    title: "Pourquoi vérifier mon identité ?",
    answer: (
      <>
        Pour que ton argent n’aille qu’à toi. C’est nécessaire avant le premier
        retrait, et tant que ce n’est pas fait, le total de tes gains est limité
        à 10 000 FCFA. Prépare ta pièce et fais-le depuis{" "}
        <Link href="/identite">Vérifier mon identité</Link>.
      </>
    ),
    words: "pièce carte identité passeport vérification kyc selfie plafond",
    for: "CREATOR",
  },
  {
    id: "numero",
    title: "Je n’ai plus mon numéro",
    answer: (
      <>
        Si tu as confirmé un e-mail, connecte-toi avec lui :{" "}
        <Link href="/login?mode=email">recevoir un code par e-mail</Link>. Tu
        peux ensuite changer ton numéro dans{" "}
        <Link href="/profil">Mon profil</Link>.
      </>
    ),
    words: "numéro perdu sim téléphone changer connexion bloqué",
    for: "ALL",
  },
  {
    id: "cout",
    title: "Combien coûte une campagne ?",
    answer:
      "Tu choisis ton budget. Le minimum dépend du réseau : 20 000 FCFA pour un statut WhatsApp, 25 000 FCFA pour TikTok ou Instagram. Pour un visuel que tu fournis, compte 1 000 FCFA pour 1 000 vues vérifiées. Le prix est affiché avant de payer.",
    words: "prix tarif budget campagne minimum coût annonceur publicité",
    for: "ADVERTISER",
    home: true,
  },
  {
    id: "sequestre",
    title: "Que devient mon budget ?",
    answer:
      "Il reste bloqué en séquestre et ne sort que pour des vues vérifiées. À la fin de la campagne, ce qui n’a pas été utilisé revient dans ton portefeuille.",
    words: "séquestre remboursement budget rendu reste argent annonceur",
    for: "ADVERTISER",
  },
  {
    id: "campagne-refusee",
    title: "Pourquoi ma campagne n’est pas encore visible ?",
    answer:
      "L’équipe regarde chaque campagne avant de la montrer aux créateurs. Si quelque chose manque, le motif est écrit sur la campagne et le budget revient dans ton portefeuille.",
    words: "campagne attente validation refusée visible créateurs",
    for: "ADVERTISER",
  },
  {
    id: "supprimer",
    title: "Comment supprimer mon compte ?",
    answer: (
      <>
        Retire d’abord ton argent, puis va dans{" "}
        <Link href="/profil">Mon profil</Link>, « Mes données ». Tout est
        expliqué dans{" "}
        <Link href="/supprimer-mon-compte">Supprimer mon compte</Link>.
      </>
    ),
    words: "supprimer effacer compte données fermer",
    for: "ALL",
  },
];

const plain = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

// Words that say nothing about the subject.
const EMPTY = new Set(
  "au aux avec ce ces cette comment dans de des du elle en est et fait faire faut il je la le les leur ma mais me mes mon ne notre nous on ou par pas peut peux plus pour pourquoi qu quand que quel quelle quels quelles qui sa se ses si son sont suis sur ta te tes ton tu un une vos votre vous y".split(
    " ",
  ),
);

const tokens = (s: string) =>
  plain(s)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !EMPTY.has(w));

/** Questions about the typed words, best first (accents and case aside). */
export function searchQuestions(typed: string, all = QUESTIONS) {
  const words = tokens(typed);
  if (!words.length) return typed.trim().length > 1 ? [] : all;
  // "retirer" finds "retire", "pay" finds "payé".
  const has = (list: string[], w: string) =>
    list.some((t) => t.startsWith(w) || (t.length > 3 && w.startsWith(t)));
  return all
    .map((q) => {
      const main = tokens(`${q.title} ${q.words}`);
      const answer = tokens(typeof q.answer === "string" ? q.answer : "");
      const score = words.reduce(
        (n, w) => n + (has(main, w) ? 3 : has(answer, w) ? 1 : 0),
        0,
      );
      return { q, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((r) => r.q);
}
