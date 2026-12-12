// Images distantes des cartes (rang, etc.) : chaque URL est téléchargée une fois, puis gardée en mémoire.
// Avant, chaque carte retéléchargeait ses icônes, son filigrane, la flamme et les badges.
// - Une même URL demandée plusieurs fois en même temps ne donne qu'un seul téléchargement.
// - Un échec n'est jamais gardé : la carte suivante réessaie.
// - Une durée de vie (dureeMs) pour les images qui peuvent changer, comme les avatars. Les autres restent en mémoire.
// - Capacité bornée : quand le cache est plein, l'entrée utilisée le moins récemment part en premier.

const { loadImage } = require("@napi-rs/canvas");

const CAPACITE_MAX = 100;
const DUREE_AVATAR_MS = 30 * 60 * 1000;

const entrees = new Map(); // url -> { promesse, expire }, dans l'ordre d'utilisation (le plus ancien en premier)

/**
 * @param {string} url
 * @param {object} [options]
 * @param {number} [options.dureeMs] durée de vie de l'entrée ; infinie par défaut
 * @param {() => number} [options.horloge] instant courant en ms (remplacé par les tests)
 * @param {(url: string) => Promise<any>} [options.chargeur] chargement réel (loadImage par défaut)
 * @returns {Promise<any>} l'image chargée
 */
function chargerImageDistante(url, { dureeMs = Infinity, horloge = Date.now, chargeur = loadImage } = {}) {
  const maintenant = horloge();
  const existante = entrees.get(url);
  if (existante && existante.expire > maintenant) {
    // Utilisée à nouveau : elle passe en fin de file, donc elle sera la dernière à partir.
    entrees.delete(url);
    entrees.set(url, existante);
    return existante.promesse;
  }
  entrees.delete(url);

  // Promise.resolve().then : une erreur levée de façon synchrone par le chargeur devient un rejet ordinaire.
  const promesse = Promise.resolve().then(() => chargeur(url));
  const entree = { promesse, expire: maintenant + dureeMs };
  entrees.set(url, entree);
  // Un échec retire l'entrée (si elle n'a pas déjà été remplacée). L'appelant reçoit toujours le rejet.
  promesse.catch(() => {
    if (entrees.get(url) === entree) entrees.delete(url);
  });

  while (entrees.size > CAPACITE_MAX) {
    entrees.delete(entrees.keys().next().value);
  }
  return promesse;
}

// Remise à zéro, pour les tests uniquement.
function viderCacheImages() {
  entrees.clear();
}

module.exports = { chargerImageDistante, viderCacheImages, CAPACITE_MAX, DUREE_AVATAR_MS };
