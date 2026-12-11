"use strict";
// Règles des sanctions manuelles (/sanction) et mise en forme du casier. Fonctions pures : ni écriture, ni appel à Discord.
const { PermissionFlagsBits } = require("discord.js");
const { enGras } = require("./typographie");

// Discord limite un timeout à 28 jours.
const DUREE_MAX_TIMEOUT_MINUTES = 40320;
// Même seuil que l'automod : au 3e avertissement, le membre est mis en sourdine.
const SEUIL_MUTE = 3;
const ENTREES_AFFICHEES = 10;
// Un champ d'embed accepte 1024 caractères au maximum.
const LIMITE_CHAMP = 1024;
const DROITS_SANCTIONS = ["ModerateMembers", "KickMembers", "BanMembers"];
const LIBELLES_TYPES = {
  automod: "Automod",
  avertissement: "Avertissement",
  timeout: "Timeout",
  expulsion: "Expulsion",
  bannissement: "Bannissement",
  retrait: "Retrait",
};
const DESCRIPTION_TIMEOUT = "Le membre ne peut plus écrire ni parler pendant la durée.";

// Durée lisible à partir de minutes : « 10 minutes », « 1 heure », « 2 jours ».
function formaterDuree(minutes) {
  for (const [taille, unite] of [[1440, "jour"], [60, "heure"], [1, "minute"]]) {
    if (minutes >= taille && minutes % taille === 0) {
      const nombre = minutes / taille;
      return `${nombre} ${unite}${nombre > 1 ? "s" : ""}`;
    }
  }
  return `${minutes} minute${minutes > 1 ? "s" : ""}`;
}

function timeoutDe(minutes) {
  return {
    type: "timeout",
    libelle: `Timeout de ${formaterDuree(minutes)}`,
    emoji: "🔇",
    minutes,
    permission: "ModerateMembers",
    description: DESCRIPTION_TIMEOUT,
  };
}

const SANCTIONS = {
  avertissement: {
    type: "avertissement",
    libelle: "Avertissement",
    emoji: "⚠️",
    permission: "ModerateMembers",
    description: `Compte dans le casier. Au ${SEUIL_MUTE}e avertissement, mute de 3 jours.`,
  },
  timeout10: timeoutDe(10),
  timeout60: timeoutDe(60),
  timeout1440: timeoutDe(1440),
  timeout10080: timeoutDe(10080),
  expulsion: {
    type: "expulsion",
    libelle: "Expulsion",
    emoji: "👢",
    permission: "KickMembers",
    description: "Le membre quitte le serveur. Il peut revenir avec une invitation.",
  },
  bannissement: {
    type: "bannissement",
    libelle: "Bannissement",
    emoji: "🔨",
    permission: "BanMembers",
    description: "Le membre est banni du serveur.",
  },
};

// Les choix du menu /sanction, dans l'ordre du tableau ci-dessus.
function choixSanctions() {
  return Object.entries(SANCTIONS).map(([valeur, sanction]) => ({
    label: `${sanction.emoji} ${sanction.libelle}`,
    value: valeur,
    description: sanction.description,
  }));
}

function permissionDe(sanction) {
  return PermissionFlagsBits[sanction.permission];
}

// Contrôle de la cible avant une sanction. Renvoie le message pour la personne qui sanctionne, ou null si la sanction peut partir.
function verifierCible({ auteur, cible, bot, proprietaireId, sanction }) {
  if (!cible) return enGras("😵丨Membre introuvable. Il a peut-être quitté le serveur.");
  if (cible.id === auteur.id) return enGras("🤨丨Tu ne peux pas te sanctionner toi-même.");
  if (cible.id === bot.id) return enGras("🤖丨Je ne peux pas me sanctionner moi-même.");
  if (cible.id === proprietaireId) return enGras("👑丨Le propriétaire du serveur ne peut pas être sanctionné.");
  if (auteur.id !== proprietaireId && cible.positionRole >= auteur.positionRole) {
    return enGras("↘️丨Ce membre a un rôle égal ou supérieur au tien : tu ne peux pas le sanctionner.");
  }
  const bloque = (action) => enGras(`🔒丨Je ne peux pas ${action} : son rôle est au-dessus du mien, ou il me manque une permission.`);
  if (sanction.type === "timeout" && !cible.moderable) return bloque("mettre ce membre en timeout");
  if (sanction.type === "expulsion" && !cible.expulsable) return bloque("expulser ce membre");
  if (sanction.type === "bannissement" && !cible.bannable) return bloque("bannir ce membre");
  return null;
}

function libelleType(type) {
  return LIBELLES_TYPES[type] ?? type;
}

function tronquer(texte, longueur) {
  return texte.length > longueur ? `${texte.slice(0, longueur - 1)}…` : texte;
}

// Une ligne du casier : date, type, précisions et auteur.
function ligneHistorique(entree) {
  const secondes = Math.floor(new Date(entree.date).getTime() / 1000);
  const date = Number.isFinite(secondes) ? `<t:${secondes}:d> ` : "";
  const precisions = [entree.detail, tronquer(entree.raison ?? "", 120)].filter(Boolean).join(" · ");
  const auteur = entree.auteurNom ? ` (par ${entree.auteurNom})` : "";
  return `${date}**${libelleType(entree.type)}**${precisions ? ` : ${precisions}` : ""}${auteur}`;
}

// Les dernières entrées, les plus récentes d'abord, sans dépasser la taille d'un champ d'embed.
function formaterHistorique(entrees = []) {
  if (!entrees.length) return "Aucune sanction enregistrée.";
  const lignes = [];
  let longueur = 0;
  for (const entree of [...entrees].slice(-ENTREES_AFFICHEES).reverse()) {
    const ligne = ligneHistorique(entree);
    if (longueur + ligne.length + 1 > LIMITE_CHAMP) break;
    lignes.push(ligne);
    longueur += ligne.length + 1;
  }
  return lignes.join("\n");
}

// Ce qui s'affiche en tête du casier : nombre d'avertissements, mute éventuel, historique.
function resumeCasier(casier, maintenant = new Date()) {
  const finMute = casier?.muteEnd ? new Date(casier.muteEnd) : null;
  const mute = finMute && finMute > maintenant ? `Jusqu'au <t:${Math.floor(finMute.getTime() / 1000)}:f>` : "Aucun";
  return {
    avertissements: casier?.warnings ?? 0,
    mute,
    historique: formaterHistorique(casier?.historique),
  };
}

module.exports = {
  SANCTIONS,
  SEUIL_MUTE,
  DUREE_MAX_TIMEOUT_MINUTES,
  DROITS_SANCTIONS,
  formaterDuree,
  choixSanctions,
  permissionDe,
  verifierCible,
  libelleType,
  ligneHistorique,
  formaterHistorique,
  resumeCasier,
};
