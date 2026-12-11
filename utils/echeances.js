"use strict";
// Échéances automatiques : la fin des concours et des sondages est vérifiée toutes les 30 secondes.
// Un redémarrage rattrape les échéances passées pendant l'arrêt, car elles restent enregistrées en base.
const { terminerConcoursEchus } = require("./concours");
const { terminerSondagesEchus } = require("./sondage");

const PERIODE_ECHEANCES_MS = 30 * 1000;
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
    } finally {
      enCours = false;
    }
  };

  setTimeout(passage, 15 * 1000);
  setInterval(passage, PERIODE_ECHEANCES_MS);
}

module.exports = { demarrerEcheances };
