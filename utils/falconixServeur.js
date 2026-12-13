"use strict";
// Interrupteur des Falconix du serveur, réglé dans /setconfig (section Falconix).
// Coupé : plus de boutique ni de bouton « Boutique » dans /rank, plus de Falconix gagnés (bonus Daily, bingo, prestige),
// et la récupération du Daily ne se paie plus qu'avec un jeton de rattrapage. Les soldes restent en base :
// les réactiver rend de nouveau les Falconix disponibles.
const configServeurModule = require("./configServeur");

// Vrai sauf si l'administrateur a coupé les Falconix : un serveur sans réglage les garde.
function falconixActifPour(configuration) {
  return configuration?.falconixActif !== false;
}

// Lit le réglage du serveur (cache de 60 s). Si la base ne répond pas, on garde le comportement d'avant : Falconix actifs.
async function falconixActifServeur(serverID) {
  try {
    return falconixActifPour(await configServeurModule.configServeur(serverID));
  } catch (erreur) {
    console.error("[FALCONIX] Réglage du serveur illisible :", erreur?.message ?? erreur);
    return true;
  }
}

// Montant saisi en Falconix : nombre positif, 1000 au plus, avec au plus 3 décimales (virgule ou point).
// Renvoie le montant arrondi, ou null si la saisie n'est pas valide.
const FORME_MONTANT = /^\d{1,4}([.,]\d{1,3})?$/;
function lireMontantFalconix(saisie) {
  const texte = String(saisie ?? "").trim();
  if (!FORME_MONTANT.test(texte)) return null;
  const montant = Number(texte.replace(",", "."));
  if (!(montant > 0) || montant > 1000) return null;
  return Math.round(montant * 1000) / 1000;
}

// Ce qu'un prestige ajoute au profil : un Falconix offert seulement si les Falconix sont actifs.
function incrementationPrestige(falconixActif) {
  return falconixActif ? { prestige: 1, falconix: 1 } : { prestige: 1 };
}

module.exports = { falconixActifPour, falconixActifServeur, lireMontantFalconix, incrementationPrestige };
