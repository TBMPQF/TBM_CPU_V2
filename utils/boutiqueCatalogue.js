"use strict";
// Catalogue de la boutique : types d'articles, catalogue par défaut et règles de saisie.
// Module sans dépendance à Discord ni à la base de données : il se charge seul, sans bot ni MongoDB.

const HEURE_MS = 60 * 60 * 1000;

const LIMITES = {
  articles: 25, // un menu Discord affiche 25 choix au plus
  nom: 60,
  description: 200,
  emoji: 40,
  imageURL: 500,
  prixMax: 1000,
  dureeHeures: 8760, // un an
  jetons: 20,
  xpMax: 10000,
  stock: 9999, // quantité maximale d'un article à stock limité
  promoPourcentage: 90, // réduction maximale d'une promotion
  promoDureeHeures: 720, // trente jours
};

const TITRE_PAR_DEFAUT = "Intendance de l'escadron";

// « reglage » : la valeur que l'administrateur renseigne en plus du prix.
//   duree  → dureeHeures (rôle temporaire, boost d'XP)
//   jetons → valeur (nombre de jetons offerts)
//   xpMax  → valeur (XP maximum tirée dans un coffre)
// Les prix sont calés sur les revenus réels : le Daily offre 0,3 à 0,7 Falconix avec 8 % de chance par défaut, réglable dans /setconfig (≈ 0,04 par jour).
const TYPES = {
  role_temporaire: {
    libelle: "Rôle temporaire",
    description: "Un rôle pendant une durée limitée",
    exigeRole: true,
    reglage: "duree",
    defaut: { nom: "Couleur du pseudo", emoji: "🎨", prix: 0.5, dureeHeures: 168, valeur: 1, description: "Un rôle coloré pendant 7 jours." },
  },
  role_permanent: {
    libelle: "Rôle permanent",
    description: "Un rôle gardé à vie, acheté une seule fois",
    exigeRole: true,
    reglage: null,
    defaut: { nom: "Rôle prestige", emoji: "👑", prix: 2.5, dureeHeures: 0, valeur: 1, description: "Un rôle gardé à vie." },
  },
  boost_xp: {
    libelle: "Boost d'XP",
    description: "XP multipliée pendant une durée",
    exigeRole: false,
    reglage: "duree",
    defaut: { nom: "Boost d'XP ×2", emoji: "⚡", prix: 0.2, dureeHeures: 24, valeur: 2, description: "XP doublée pendant 24 h." },
  },
  jeton_rattrapage: {
    libelle: "Jeton de rattrapage",
    description: "Rattrape un Daily manqué sans Falconix",
    exigeRole: false,
    reglage: "jetons",
    defaut: { nom: "Jeton de rattrapage", emoji: "🎟️", prix: 0.8, dureeHeures: 0, valeur: 1, description: "Rattrape un Daily manqué sans payer de Falconix." },
  },
  coffre: {
    libelle: "Coffre à tirage",
    description: "Tirage aléatoire d'XP, jusqu'à un maximum",
    exigeRole: false,
    reglage: "xpMax",
    defaut: { nom: "Coffre à tirage", emoji: "🎁", prix: 0.25, dureeHeures: 0, valeur: 300, description: "Tire de l'XP au hasard, jusqu'à un maximum." },
  },
};

const TYPES_ARTICLE = Object.keys(TYPES);

const LIBELLE_REGLAGE = {
  duree: `Durée en heures (1 à ${LIMITES.dureeHeures})`,
  jetons: `Nombre de jetons (1 à ${LIMITES.jetons})`,
  xpMax: `XP maximum du tirage (1 à ${LIMITES.xpMax})`,
};

const exigeRole = (type) => Boolean(TYPES[type]?.exigeRole);
const libelleType = (type) => TYPES[type]?.libelle ?? type;

// Premier catalogue proposé à un serveur sans configuration. Les articles liés à un rôle se créent depuis /setconfig,
// car un rôle n'existe que sur un serveur donné.
function catalogueParDefaut() {
  return ["boost_xp", "jeton_rattrapage", "coffre"].map((type) => {
    const d = TYPES[type].defaut;
    return {
      articleID: type,
      nom: d.nom,
      description: d.description,
      emoji: d.emoji,
      type,
      prix: d.prix,
      valeur: d.valeur,
      dureeHeures: d.dureeHeures,
      roleID: null,
      actif: true,
    };
  });
}

// Affichage : 2,5 ou 0,25 (virgule française, trois décimales au plus).
function formaterFalconix(montant) {
  return (Number(montant) || 0).toLocaleString("fr-FR", { maximumFractionDigits: 3 });
}

// Valeur pré-remplie dans un formulaire : 0,8 (sans séparateur de milliers).
function formaterSaisieFalconix(montant) {
  return String(Number(montant) || 0).replace(".", ",");
}

function formaterDuree(heures) {
  if (!heures) return "";
  if (heures % 24 === 0) {
    const jours = heures / 24;
    return `${jours} jour${jours > 1 ? "s" : ""}`;
  }
  return `${heures} h`;
}

// Dit si un article peut être proposé à un membre, et pourquoi il ne l'est pas.
// statut : disponible | possede | actif | non_configure | inactif
function etatPour(article, profil, maintenant = new Date()) {
  if (!article.actif) return { disponible: false, statut: "inactif" };
  if (exigeRole(article.type) && !article.roleID) return { disponible: false, statut: "non_configure" };

  const achats = profil?.achats ?? [];
  if (article.type === "role_permanent" && achats.some((a) => a.articleID === article.articleID)) {
    return { disponible: false, statut: "possede" };
  }
  if (article.type === "role_temporaire") {
    const encours = achats.find(
      (a) => a.articleID === article.articleID && a.expireLe && new Date(a.expireLe) > maintenant
    );
    if (encours) return { disponible: false, statut: "actif", expireLe: new Date(encours.expireLe) };
  }
  if (article.type === "boost_xp" && profil?.boostXpJusqua && new Date(profil.boostXpJusqua) > maintenant) {
    return { disponible: false, statut: "actif", expireLe: new Date(profil.boostXpJusqua) };
  }
  if (Number.isInteger(article.stock) && article.stock <= 0) return { disponible: false, statut: "epuise" };
  return { disponible: true, statut: "disponible" };
}

// Promotion en cours à l'instant donné : un pourcentage, et une fin dans le futur.
function promoActive(article, maintenant = new Date()) {
  return Number.isInteger(article.promoPourcentage) && Boolean(article.promoFinLe) && new Date(article.promoFinLe) > maintenant;
}

// Prix payé à l'instant donné : la promotion en cours retire son pourcentage (arrondi au millième, 0,001 au minimum).
function prixActuel(article, maintenant = new Date()) {
  if (!promoActive(article, maintenant)) return article.prix;
  const reduit = (article.prix * (100 - article.promoPourcentage)) / 100;
  return Math.max(0.001, Math.round(reduit * 1000) / 1000);
}

function nouvelIdArticle() {
  return `art_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// Prix : accepte la virgule ou le point, arrondi au millième, strictement positif.
function lirePrix(texte) {
  const montant = Number(String(texte ?? "").trim().replace(",", "."));
  if (!Number.isFinite(montant) || montant <= 0 || montant > LIMITES.prixMax) return null;
  const arrondi = Math.round(montant * 1000) / 1000;
  return arrondi > 0 ? arrondi : null;
}

// Entier saisi dans un formulaire, entre min et max (bornes incluses).
function lireEntier(texte, min, max) {
  const brut = String(texte ?? "").trim();
  if (!/^\d+$/.test(brut)) return null;
  const nombre = Number(brut);
  return nombre >= min && nombre <= max ? nombre : null;
}

// Contrôle une saisie d'article. Renvoie { article } prêt à enregistrer, ou { erreur } avec un message pour l'administrateur.
function validerArticle({ articleID = nouvelIdArticle(), type, nom, prix, emoji = "", description = "", reglage, roleID = null, actif = true }) {
  const def = TYPES[type];
  if (!def) return { erreur: "Type d'article inconnu." };

  const nomPropre = String(nom ?? "").trim();
  if (nomPropre.length < 1 || nomPropre.length > LIMITES.nom) {
    return { erreur: `Le nom doit faire entre 1 et ${LIMITES.nom} caractères.` };
  }
  const prixPropre = lirePrix(prix);
  if (prixPropre === null) {
    return { erreur: `Le prix doit être un nombre entre 0,001 et ${LIMITES.prixMax} Falconix.` };
  }
  const emojiPropre = String(emoji ?? "").trim();
  if (emojiPropre.length > LIMITES.emoji) {
    return { erreur: `L'emoji ne peut pas dépasser ${LIMITES.emoji} caractères.` };
  }
  const descriptionPropre = String(description ?? "").trim();
  if (descriptionPropre.length > LIMITES.description) {
    return { erreur: `La description ne peut pas dépasser ${LIMITES.description} caractères.` };
  }

  const article = {
    articleID,
    nom: nomPropre,
    description: descriptionPropre,
    emoji: emojiPropre,
    type,
    prix: prixPropre,
    valeur: def.defaut.valeur ?? 1,
    dureeHeures: def.defaut.dureeHeures ?? 0,
    roleID: null,
    actif,
  };

  if (def.exigeRole) {
    if (!/^\d{17,20}$/.test(String(roleID ?? ""))) return { erreur: "Choisis un rôle valide." };
    article.roleID = String(roleID);
  }

  if (def.reglage === "duree") {
    const heures = lireEntier(reglage, 1, LIMITES.dureeHeures);
    if (heures === null) return { erreur: `La durée doit être un nombre entier d'heures, entre 1 et ${LIMITES.dureeHeures}.` };
    article.dureeHeures = heures;
  } else if (def.reglage === "jetons") {
    const jetons = lireEntier(reglage, 1, LIMITES.jetons);
    if (jetons === null) return { erreur: `Le nombre de jetons doit être entre 1 et ${LIMITES.jetons}.` };
    article.valeur = jetons;
  } else if (def.reglage === "xpMax") {
    const xp = lireEntier(reglage, 1, LIMITES.xpMax);
    if (xp === null) return { erreur: `Le maximum d'XP doit être entre 1 et ${LIMITES.xpMax}.` };
    article.valeur = xp;
  }

  return { article };
}

// Stock et promotion d'un article, saisis dans un même formulaire. Stock vide = illimité ; promotion vide = aucune.
// Une promotion demande à la fois un pourcentage et une durée : la fin se calcule à l'enregistrement.
function validerStockPromo({ stock = "", pourcentage = "", duree = "" } = {}) {
  const stockBrut = String(stock ?? "").trim();
  const stockPropre = stockBrut === "" ? null : lireEntier(stockBrut, 0, LIMITES.stock);
  if (stockBrut !== "" && stockPropre === null) {
    return { erreur: `Le stock doit être un nombre entier entre 0 et ${LIMITES.stock} (vide = illimité).` };
  }

  const pourcentageBrut = String(pourcentage ?? "").trim();
  const dureeBrute = String(duree ?? "").trim();
  if (pourcentageBrut === "" && dureeBrute === "") return { stock: stockPropre, promo: null };
  if (pourcentageBrut === "" || dureeBrute === "") {
    return { erreur: "Une promotion demande un pourcentage et une durée : renseigne les deux, ou laisse les deux vides." };
  }
  const pourcentagePropre = lireEntier(pourcentageBrut, 1, LIMITES.promoPourcentage);
  if (pourcentagePropre === null) {
    return { erreur: `La réduction doit être un nombre entier entre 1 et ${LIMITES.promoPourcentage} %.` };
  }
  const heures = lireEntier(dureeBrute, 1, LIMITES.promoDureeHeures);
  if (heures === null) {
    return { erreur: `La durée doit être un nombre entier d'heures, entre 1 et ${LIMITES.promoDureeHeures}.` };
  }
  return { stock: stockPropre, promo: { pourcentage: pourcentagePropre, dureeHeures: heures } };
}

module.exports = {
  HEURE_MS,
  LIMITES,
  TITRE_PAR_DEFAUT,
  TYPES,
  TYPES_ARTICLE,
  LIBELLE_REGLAGE,
  exigeRole,
  libelleType,
  catalogueParDefaut,
  formaterFalconix,
  formaterSaisieFalconix,
  formaterDuree,
  etatPour,
  nouvelIdArticle,
  lirePrix,
  lireEntier,
  validerArticle,
  validerStockPromo,
  promoActive,
  prixActuel,
};
