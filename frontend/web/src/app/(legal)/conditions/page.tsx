import type { Metadata } from "next";
import Link from "next/link";
import { MIN_PAID_VIEWS } from "@/lib/api";
import { LegalPage, Publisher } from "../legal-page";

export const metadata: Metadata = {
  title: "Conditions d’utilisation · Viewzo",
  description: "Les règles entre Viewzo, les créateurs et les annonceurs.",
};

export default function TermsPage() {
  return (
    <LegalPage
      title="Conditions d’utilisation"
      brief={[
        "Tu dois avoir 18 ans ou plus.",
        `Tu es payé seulement pour des vues vérifiées, à partir de ${MIN_PAID_VIEWS}.`,
        "L’argent d’une campagne reste en séquestre jusqu’à la vérification.",
        "Tu peux contester une décision et supprimer ton compte.",
      ]}
      sections={[
        {
          id: "objet",
          title: "De quoi il s’agit",
          body: (
            <>
              <p>
                Viewzo met en relation des annonceurs, qui paient pour faire
                voir leur marque, et des créateurs, qui publient ces contenus
                sur leurs propres comptes et sont payés pour les vues vérifiées.
                Viewzo propose aussi un Marché, où des boutiques présentent
                leurs produits, et des ventes en live.
              </p>
              <p>
                Viewzo est édité par <Publisher field="name" /> (voir les{" "}
                <Link href="/mentions-legales">mentions légales</Link>). En
                créant un compte, tu acceptes ces conditions. L’accord est
                enregistré avec sa date et la version du texte.
              </p>
            </>
          ),
        },
        {
          id: "compte",
          title: "Ton compte",
          body: (
            <ul>
              <li>
                Il faut avoir <strong>18 ans ou plus</strong>. Un compte dont la
                pièce d’identité montre moins de 18 ans n’est pas vérifié et ne
                peut pas retirer d’argent.
              </li>
              <li>
                Un compte par personne, avec un numéro et des informations qui
                sont les tiens. Tu gardes ton mot de passe pour toi.
              </li>
              <li>
                Les comptes de réseaux sociaux que tu ajoutes doivent t’appartenir.
                L’équipe les vérifie avant de t’ouvrir des tâches.
              </li>
              <li>
                Les retraits s’ouvrent après la vérification de ton identité.
              </li>
              <li>
                Tu peux supprimer ton compte quand tu veux depuis{" "}
                <Link href="/profil">ton profil</Link>, une fois ton argent
                retiré et tes campagnes, publications et litiges terminés. Ce qui
                est effacé et ce qui est gardé est écrit dans la page{" "}
                <Link href="/confidentialite#duree">Confidentialité</Link>.
              </li>
            </ul>
          ),
        },
        {
          id: "gains",
          title: "Tes gains",
          body: (
            <ul>
              <li>
                Avant d’accepter une tâche, tu vois ce qu’elle paie pour 1 000
                vues vérifiées. Ce prix ne change plus pour cette tâche.
              </li>
              <li>
                Une publication est payée à partir de {MIN_PAID_VIEWS} vues
                vérifiées, dans la limite du budget qui reste à la campagne. En
                dessous, elle ne rapporte rien.
              </li>
              <li>
                Les vues sont vérifiées par l’équipe, avec tes captures et, quand
                c’est possible, les chiffres du réseau. Les vues achetées,
                automatiques ou échangées ne comptent pas.
              </li>
              <li>
                Les gains d’un mois peuvent être retirés à partir du 1er du mois
                suivant, ou après 3 jours pour les créateurs certifiés. Avant la
                vérification d’identité, le total des gains est limité à
                10 000 FCFA.
              </li>
              <li>
                La publication doit rester en ligne 30 jours (24 heures pour un
                Statut WhatsApp). Si tu la supprimes avant, les gains encore en
                attente sont repris.
              </li>
              <li>
                Un retrait est envoyé par Mobile Money au numéro que tu donnes,
                après contrôle de l’équipe. Le montant minimum est affiché dans
                le portefeuille. Tu déclares toi-même tes revenus.
              </li>
            </ul>
          ),
        },
        {
          id: "campagnes",
          title: "Tes campagnes",
          body: (
            <ul>
              <li>
                Le budget est payé d’avance et reste en séquestre : il ne sort
                que pour des vues vérifiées. Le prix comprend la part du créateur
                et celle de Viewzo.
              </li>
              <li>
                L’équipe vérifie chaque campagne avant de la montrer aux
                créateurs et peut la refuser, avec le motif.
              </li>
              <li>
                À la fin de la campagne, la part du budget qui n’a pas été
                dépensée revient dans ton portefeuille.
              </li>
              <li>
                Tu garantis que tu as le droit d’utiliser les images, les vidéos,
                les sons et les marques que tu envoies. Tu autorises Viewzo et
                les créateurs de la campagne à les publier pour elle.
              </li>
              <li>
                Viewzo ne promet pas un nombre de vues : les réseaux décident de
                ce qu’ils montrent.
              </li>
              <li>
                Les créateurs signalent que la publication est une publicité,
                comme la loi et les réseaux le demandent.
              </li>
            </ul>
          ),
        },
        {
          id: "marche",
          title: "Marché et lives",
          body: (
            <ul>
              <li>
                Sur le Marché et dans les lives, la vente se fait entre la
                boutique et l’acheteur. La boutique répond de ses produits, de
                leurs prix et de leur livraison.
              </li>
              <li>
                L’équipe peut retirer un produit, un live ou une boutique qui ne
                respecte pas ces conditions.
              </li>
            </ul>
          ),
        },
        {
          id: "interdits",
          title: "Contenus interdits",
          body: (
            <>
              <p>Sont refusés, dans les campagnes, les publications et les boutiques :</p>
              <ul>
                <li>
                  la haine, la violence, le harcèlement et les contenus sexuels ;
                </li>
                <li>tout ce qui met en scène ou vise des mineurs ;</li>
                <li>
                  les arnaques, les promesses de gains, les faux médicaments, les
                  armes, les drogues et les contrefaçons ;
                </li>
                <li>
                  les fausses informations et l’usurpation d’une personne ou
                  d’une marque ;
                </li>
                <li>ce que la loi de ton pays ou le réseau interdit.</li>
              </ul>
              <p>
                Fausses captures, vues achetées, plusieurs comptes pour une même
                personne : les gains concernés sont annulés et le compte peut
                être suspendu, avec le motif.
              </p>
            </>
          ),
        },
        {
          id: "litiges",
          title: "Litiges",
          body: (
            <ul>
              <li>
                Un créateur peut contester un refus ou un nombre de vues, un
                annonceur une publication validée, une fois chacun, depuis la
                publication. Les gains concernés sont bloqués le temps de la
                décision.
              </li>
              <li>L’équipe décide et écrit son motif.</li>
              <li>
                Si la réponse ne te convient pas, écris-nous d’abord. Le droit
                applicable et le tribunal compétent sont à préciser par le
                juriste.
              </li>
            </ul>
          ),
        },
        {
          id: "changements",
          title: "Changements",
          body: (
            <p>
              Quand ces conditions changent, Viewzo te montre la nouvelle version
              et te demande ton accord avant de continuer. Si tu ne l’acceptes
              pas, tu peux retirer ton argent et supprimer ton compte.
            </p>
          ),
        },
        {
          id: "contact",
          title: "Nous écrire",
          body: (
            <p>
              Par e-mail : <Publisher field="email" />
            </p>
          ),
        },
      ]}
    />
  );
}
