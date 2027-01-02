import type { Metadata } from "next";
import Link from "next/link";
import { DIDIT_KEEPS } from "@/lib/legal";
import { Blank, LegalPage, Publisher } from "../legal-page";

export const metadata: Metadata = {
  title: "Confidentialité",
  description: "Quelles informations Viewzo garde, pourquoi et combien de temps.",
};

// What is written here is what the code does: the times come from
// cloudflare/api/src (retention.ts, account-deletion.ts, jobs.ts, backup.ts).
const KEPT: [string, string][] = [
  ["Ton compte, tes réseaux, ta boutique", "Jusqu’à la suppression du compte"],
  [
    "Tes captures d’écran de vues",
    "90 jours après la fin de la campagne, plus longtemps seulement si une vérification ou un litige est en cours. Ensuite l’image est effacée, les chiffres et les dates restent",
  ],
  [
    "Le résultat de ta vérification d’identité",
    "Jusqu’à la suppression du compte si elle est acceptée. Refusée ou abandonnée : 90 jours, puis ton nom, ta date de naissance et les informations de ta pièce sont effacés",
  ],
  [
    "Tes photos d’identité (chez Didit)",
    "30 jours, ou moins si tu supprimes ton compte avant",
  ],
  [
    "Les fichiers de tes campagnes",
    "Jusqu’à la suppression du compte ; 1 jour s’ils ne servent à aucune campagne",
  ],
  [
    "Tes connexions (appareil, adresse IP)",
    "7 jours après la fin de la connexion, qui se ferme seule après 30 jours sans visite",
  ],
  ["Les codes reçus par SMS ou e-mail", "7 jours"],
  [
    "Tes paiements et tes retraits (montant, numéro, nom du bénéficiaire)",
    "10 ans, pour la comptabilité",
  ],
  ["Les copies de sécurité", "35 jours environ, puis elles s’effacent seules"],
];

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Confidentialité"
      brief={[
        "Viewzo garde ce qu’il faut pour vérifier tes vues et te payer, rien de plus.",
        "Tes photos d’identité ne sont pas gardées par Viewzo : elles vont chez Didit, qui les vérifie.",
        "Tes captures sont effacées 90 jours après la campagne.",
        "Tu peux télécharger tes données et supprimer ton compte depuis ton profil.",
        "Pas de publicité ciblée, pas de vente de tes informations.",
      ]}
      sections={[
        {
          id: "responsable",
          title: "Qui est responsable",
          body: (
            <p>
              <Publisher field="name" />, <Publisher field="address" />. Pour
              toute question sur tes informations : <Publisher field="email" />
            </p>
          ),
        },
        {
          id: "informations",
          title: "Ce que Viewzo garde",
          body: (
            <ul>
              <li>
                <strong>Ton compte</strong> : prénom, numéro, e-mail, pays, mot de
                passe (sous une forme illisible), profils, date de ton accord aux
                conditions.
              </li>
              <li>
                <strong>En tant que créateur</strong> : tes comptes de réseaux et
                leur nombre d’abonnés, tes compétences, tes publications, tes
                captures, les vues, l’appareil et l’adresse IP d’où une preuve est
                envoyée.
              </li>
              <li>
                <strong>Ton identité</strong> : nom, date de naissance, type et
                pays de la pièce, 4 derniers chiffres et empreinte de son numéro,
                résultat de la vérification.
              </li>
              <li>
                <strong>En tant qu’annonceur ou boutique</strong> : tes campagnes,
                tes fichiers, ta boutique, tes produits et leurs commandes.
              </li>
              <li>
                <strong>L’argent</strong> : gains, paiements, retraits, numéro et
                nom du bénéficiaire Mobile Money.
              </li>
              <li>
                <strong>Tes connexions</strong> : appareil, navigateur, adresse
                IP, dates.
              </li>
              <li>
                <strong>Si tu te fais livrer</strong> une commande du Marché :
                ton nom, ton numéro et le point de livraison.
              </li>
            </ul>
          ),
        },
        {
          id: "pourquoi",
          title: "Pourquoi",
          body: (
            <ul>
              <li>
                Pour faire fonctionner le service que tu demandes : compte,
                tâches, vérification des vues, paiements (contrat).
              </li>
              <li>
                Pour empêcher la fraude, protéger les comptes et trancher les
                litiges (intérêt légitime).
              </li>
              <li>
                Pour respecter la loi : comptabilité, contrôle des paiements, âge
                minimum (obligation légale).
              </li>
            </ul>
          ),
        },
        {
          id: "partage",
          title: "Qui les voit",
          body: (
            <>
              <ul>
                <li>
                  <strong>L’équipe Viewzo</strong>, selon son rôle.
                </li>
                <li>
                  <strong>L’annonceur</strong> d’une campagne voit les
                  publications faites pour elle et leurs vues, pas ton numéro ni
                  ton identité.
                </li>
                <li>
                  <strong>Tout le monde</strong> voit ta boutique, si tu en
                  ouvres une : nom, description, produits, numéro WhatsApp.
                </li>
                <li>
                  <strong>Didit</strong> envoie les codes par SMS et vérifie les
                  pièces d’identité et le selfie. Les photos y sont gardées{" "}
                  {DIDIT_KEEPS ?? <Blank />}, puis effacées.
                </li>
                <li>
                  <strong>FedaPay, CinetPay ou Flutterwave</strong>, selon ton
                  pays, pour les paiements et les retraits.
                </li>
                <li>
                  <strong>Cloudflare</strong> héberge Viewzo et envoie les
                  e-mails. Les fichiers sont stockés dans l’Union européenne.
                </li>
                <li>
                  <strong>Zedeka</strong>, quand une commande du Marché est
                  livrée par ses livreurs.
                </li>
                <li>
                  Un prestataire technique d’analyse automatique : pendant un
                  live de vente, il lit les commentaires publics pour y repérer
                  les commandes, et il aide notre équipe à vérifier les captures
                  envoyées comme preuves.
                </li>
              </ul>
              <p>
                Certains de ces services travaillent hors de ton pays.
              </p>
            </>
          ),
        },
        {
          id: "duree",
          title: "Combien de temps",
          body: (
            <>
              <table>
                <thead>
                  <tr>
                    <th>Information</th>
                    <th>Gardée</th>
                  </tr>
                </thead>
                <tbody>
                  {KEPT.map(([what, time]) => (
                    <tr key={what}>
                      <td>{what}</td>
                      <td>{time}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p>
                <strong>Quand tu supprimes ton compte</strong>, ton prénom, ton
                numéro, ton e-mail, ton identité, tes réseaux, tes captures, tes
                fichiers, ta boutique et tes produits sont effacés tout de suite.
                Restent, sans ton nom : les chiffres des campagnes auxquelles tu
                as participé et le journal des décisions de l’équipe. Tes
                paiements restent avec leur numéro et leur bénéficiaire, pour la
                comptabilité.
              </p>
              <p>
                Si l’équipe avait suspendu un de tes comptes pour fraude, le nom
                de ce compte de réseau et une empreinte illisible du numéro de ta
                pièce restent, pour empêcher un retour sous un autre nom.
              </p>
            </>
          ),
        },
        {
          id: "droits",
          title: "Tes droits",
          body: (
            <>
              <ul>
                <li>
                  <strong>Voir et emporter</strong> tes informations :{" "}
                  <Link href="/profil">Mon profil</Link>, « Télécharger mes
                  données ».
                </li>
                <li>
                  <strong>Corriger</strong> ton prénom, ton numéro et ton e-mail :
                  au même endroit.
                </li>
                <li>
                  <strong>Effacer</strong> :{" "}
                  <Link href="/supprimer-mon-compte">supprimer mon compte</Link>.
                </li>
                <li>
                  <strong>T’opposer</strong> à une utilisation ou poser une
                  question : écris à <Publisher field="email" />
                </li>
              </ul>
              <p>
                Tu peux aussi te plaindre auprès de l’autorité de protection des
                données de ton pays, au Togo l’Instance de Protection des Données
                à Caractère Personnel (IPDCP).
              </p>
            </>
          ),
        },
        {
          id: "cookies",
          title: "Cookies",
          body: (
            <p>
              Un seul cookie, qui te garde connecté. Ton navigateur retient aussi
              quelques réglages, comme le profil affiché ou ta dernière adresse
              de livraison. Aucun outil de mesure ou de publicité d’un tiers.
            </p>
          ),
        },
      ]}
    />
  );
}
