"use strict";
// Durées saisies dans les fenêtres (concours, sondages) : « 30min », « 2h », « 1j 12h ».
const MINUTE_MS = 60 * 1000;
const DUREE_MIN_MS = MINUTE_MS;
const DUREE_MAX_MS = 30 * 24 * 60 * MINUTE_MS;

const DUREE_VALIDE = /^\s*(?:\d+\s*(?:jours?|j|d|heures?|h|minutes?|min|mn|m)\s*)+$/i;
const MORCEAU_DUREE = /(\d+)\s*(jours?|j|d|heures?|h|minutes?|min|mn|m)/gi;

// Renvoie une durée en millisecondes, ou null si la saisie est invalide ou hors bornes (1 minute à 30 jours).
function lireDuree(texte) {
  const brut = String(texte ?? "");
  if (!DUREE_VALIDE.test(brut)) return null;
  let total = 0;
  for (const [, nombre, unite] of brut.matchAll(MORCEAU_DUREE)) {
    const facteur = /^[jd]/i.test(unite) ? 24 * 60 * MINUTE_MS : /^h/i.test(unite) ? 60 * MINUTE_MS : MINUTE_MS;
    total += Number(nombre) * facteur;
  }
  return total >= DUREE_MIN_MS && total <= DUREE_MAX_MS ? total : null;
}

module.exports = { lireDuree, DUREE_MIN_MS, DUREE_MAX_MS };
