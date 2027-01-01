// Three-party contract (brand, creator, Viewzo) the brand accepts before
// paying an order. Draft of the Comptes Marque phase 1, waiting for the
// lawyer's review: the module stays off until it is validated. A new text
// needs a new version; the order keeps the version accepted, with the date
// and the address it was accepted from.

export const BRAND_CONTRACT_VERSION = "2027-01-01-projet";

export const BRAND_CONTRACT_TITLE = "Contrat à trois : marque, créateur et Viewzo";

const ARTICLES: [string, string][] = [
  [
    "Article 1 · Objet",
    "Viewzo met en relation la marque et un créateur vérifié pour tenir un ou plusieurs comptes marque et y publier les contenus validés par la marque. Une marque a au plus 5 comptes par réseau et par ville.",
  ],
  [
    "Article 2 · Formules",
    "(a) Compte partenaire : le compte est créé au nom de la marque, avec une adresse e-mail et un numéro de téléphone qu’elle contrôle : les siens, ou une adresse que Viewzo crée pour elle et dont il lui remet l’accès. La bio porte la mention « Partenaire de [marque] ». Le créateur le tient. (b) Compte de la marque : la marque crée le compte dans son TikTok Business Center ou son portefeuille Meta Business et donne au créateur un accès limité. Formule préférée pour Instagram. (c) Relais WhatsApp : le créateur est administrateur d’une chaîne WhatsApp de la marque.",
  ],
  [
    "Article 3 · Titulaire du compte",
    "Dans toutes les formules, la marque est titulaire du compte dès sa création. Le créateur est un utilisateur autorisé par la marque. Viewzo dispose d’un accès de secours, décrit par écrit, utilisé seulement pour remplacer un créateur ou fermer le compte à la demande de la marque. Aucun compte n’est vendu, acheté ni transféré. À la fin du contrat, la marque garde son compte et retire l’accès du créateur.",
  ],
  [
    "Article 4 · Indépendance du créateur",
    "Le créateur est un prestataire indépendant. Il choisit chaque commande, peut en refuser, choisit son heure de publication dans des fenêtres larges proposées par la marque, utilise son propre matériel et déclare lui-même ses revenus.",
  ],
  [
    "Article 5 · Contenus",
    "La marque fournit et valide chaque contenu. Elle garantit en détenir les droits, musique et images des personnes filmées comprises, et que le contenu est exact, licite et non trompeur. Elle déclare tout contenu fait par IA. Elle accorde au créateur une licence limitée à la publication sur le compte marque. Le créateur ne modifie pas le contenu, sauf l’adaptation prévue par la commande (légende, langue, sous-titres).",
  ],
  [
    "Article 6 · Transparence",
    "Chaque publication porte la mention publicitaire disponible sur le réseau (« contenu de marque », « partenariat rémunéré » ou mention dans la légende). Le créateur active l’étiquette IA sur tout contenu déclaré IA par la marque, et Viewzo le vérifie. Personne n’achète de j’aime, d’abonnés ni de vues, et aucun compte du réseau Viewzo ne commente ni n’aime les publications d’un autre pour gonfler ses chiffres.",
  ],
  [
    "Article 7 · Engagements du créateur",
    "Publier dans la fenêtre choisie, envoyer la preuve (lien et capture), répondre aux commentaires pendant 48 heures dans le ton de la marque, garder ses accès confidentiels, ne pas utiliser le compte pour autre chose.",
  ],
  [
    "Article 8 · Engagements de la marque",
    "Verser le dépôt avant le début, valider les contenus à temps, respecter la liste des secteurs refusés, garantir le créateur et Viewzo contre toute réclamation liée à ses contenus.",
  ],
  [
    "Article 9 · Non-sollicitation",
    "Pendant le contrat et 6 mois après, ni la marque ni le créateur ne se proposent directement l’un à l’autre un travail équivalent hors de Viewzo. En cas de manquement, une indemnité égale à 3 mois de commandes est due à Viewzo.",
  ],
  [
    "Article 10 · Rôle de Viewzo",
    "Vérifier les créateurs et les comptes, répartir les publications, contrôler les preuves et les vues, payer le créateur depuis le dépôt, remplacer un créateur ou un compte selon les règles publiées, rendre à la marque le dépôt non utilisé dans les 15 jours qui suivent la fin du contrat ; la part qui couvre des publications dont les vues sont encore comptées (30 jours après leur mise en ligne) est rendue dès que ce décompte est fini.",
  ],
  [
    "Article 11 · Paie, prix et contestation",
    "Prix et paie selon la grille du pays, affichée avant l’accord. Les prix sont hors taxes : la TVA du pays s’ajoute et se paie avec la commande. Le créateur est payé en Mobile Money. Une publication en retard est payée à moitié au créateur, et l’autre moitié revient à la marque en crédit. Une publication rejetée n’est ni payée ni facturée. Chaque décision de l’équipe Viewzo est motivée, et le créateur peut la contester dans les 7 jours. Une seconde personne de l’équipe tranche.",
  ],
  [
    "Article 12 · Garantie de remplacement",
    "Si 3 publications de suite font moins de 100 vues après l’échauffement, et que l’équipe Viewzo constate que la cause vient du compte et non du contenu, Viewzo remplace le compte ou le créateur sans frais. Si un compte est bloqué sans faute de la marque ni du créateur, les publications restantes sont rendues en crédit à la marque, et le créateur garde la paie des publications faites et de la création du compte.",
  ],
  [
    "Article 13 · Responsabilité",
    "La marque répond de ses contenus. Le créateur répond de ses manquements aux articles 6 et 7, dans la limite de 3 mois de paie, sauf fraude. Viewzo répond de ses engagements de l’article 10, dans la limite des sommes perçues sur la commande hors dépôt. Le dépôt reste toujours dû à la marque, déduction faite des publications faites. Aucune limite ne joue en cas de fraude ou de faute lourde. Aucune partie ne garantit l’absence de blocage par un réseau.",
  ],
  [
    "Article 14 · Données personnelles",
    "Annexe à venir : qui est responsable des données, combien de temps elles sont gardées (captures, accès, échanges), le sort des données d’abonnés visibles sur les captures, et les transferts entre pays.",
  ],
  [
    "Article 15 · Durée et fin",
    "Contrat au mois, sans engagement au-delà. Fin possible par chaque partie avec 7 jours de préavis. Fin immédiate en cas de manquement grave (fraude, secteur interdit, faux engagement).",
  ],
  [
    "Article 16 · Droit applicable et litiges",
    "Droit OHADA et du pays de la marque. Médiation par Viewzo, puis tribunal compétent. L’acceptation dans Viewzo vaut signature.",
  ],
];

export const BRAND_CONTRACT_TEXT = ARTICLES.map(([title, text]) => `${title}\n${text}`).join("\n\n");
