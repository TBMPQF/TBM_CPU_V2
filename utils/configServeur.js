// Configuration du serveur (ServerConfig) lue depuis un cache de 60 secondes.
// Utilisée à chaque message et à chaque gain d'XP : sans cache, c'était une requête en base par message.
// L'objet renvoyé est en lecture seule (lean) : ne jamais le sauvegarder.
// Un changement fait dans /setconfig peut donc prendre jusqu'à 60 secondes pour être pris en compte.
const ServerConfig = require("../models/serverConfig");

const DUREE_CACHE_MS = 60 * 1000;
const cache = new Map(); // serverID -> { valeur, expireLe }

async function configServeur(serverID) {
  const maintenant = Date.now();
  const enCache = cache.get(serverID);
  if (enCache && enCache.expireLe > maintenant) return enCache.valeur;

  // Une erreur de base remonte telle quelle et n'est pas mise en cache.
  const valeur = await ServerConfig.findOne({ serverID }).lean();
  cache.set(serverID, { valeur, expireLe: maintenant + DUREE_CACHE_MS });
  return valeur;
}

// Oublie la valeur gardée pour ce serveur : le prochain appel relit la base.
// Utilisé quand /setconfig change un réglage qui doit valoir tout de suite (interrupteur des Falconix).
function invaliderConfigServeur(serverID) {
  cache.delete(serverID);
}

module.exports = { configServeur, invaliderConfigServeur, DUREE_CACHE_MS };
