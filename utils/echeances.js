"use strict";
// Échéances automatiques : la fin des concours, des sondages et des mutes, et les rappels des sessions planifiées, sont vérifiés toutes les 30 secondes ;
// les anniversaires du jour sont vérifiés toutes les 10 minutes (une seule annonce par jour et par personne).
// Un redémarrage rattrape les échéances passées pendant l'arrêt, car elles restent enregistrées en base.
const { terminerConcoursEchus } = require("./concours");
const { terminerSondagesEchus } = require("./sondage");
const { libererMutesEchus } = require("./mutes");
const { rappelerSessions } = require("./session");
const { annoncerAnniversaires } = require("./anniversaire");

const PERIODE_ECHEANCES_MS = 30 * 1000;
const PERIODE_ANNIVERSAIRES_MS = 10 * 60 * 1000;
let demarre = false;

function demarrerEcheances(bot) {
  if (demarre) return;
  demarre = true;

  let enCours = false;
  const passage = async () => {
    if (enCours) return;
    enCours = true;
    try {
      // Un type d'échéance en erreur n'empêche pas l'autre d'être traité.
      await terminerConcoursEchus(bot, Date.now()).catch((erreur) => console.error("[ECHEANCES] Concours :", erreur));
      await terminerSondagesEchus(bot, Date.now()).catch((erreur) => console.error("[ECHEANCES] Sondages :", erreur));
      await libererMutesEchus(bot, Date.now()).catch((erreur) => console.error("[ECHEANCES] Mutes :", erreur));
      await rappelerSessions(bot, Date.now()).catch((erreur) => console.error("[ECHEANCES] Sessions :", erreur));
    } finally {
      enCours = false;
    }
  };

  let anniversairesEnCours = false;
  const passageAnniversaires = async () => {
    if (anniversairesEnCours) return;
    anniversairesEnCours = true;
    try {
      await annoncerAnniversaires(bot, Date.now());
    } catch (erreur) {
      console.error("[ECHEANCES] Anniversaires :", erreur);
    } finally {
      anniversairesEnCours = false;
    }
  };

  setTimeout(passage, 15 * 1000);
  setInterval(passage, PERIODE_ECHEANCES_MS);
  setTimeout(passageAnniversaires, 60 * 1000);
  setInterval(passageAnniversaires, PERIODE_ANNIVERSAIRES_MS);
}

module.exports = { demarrerEcheances };
