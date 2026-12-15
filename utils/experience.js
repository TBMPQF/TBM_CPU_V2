// Gain d'XP écrit en une seule opération atomique, par message ou par minute de vocal.
//
// Avant, l'XP était lue, modifiée puis sauvegardée : deux événements simultanés sur le même membre
// s'écrasaient (un gain était perdu). Ici, l'XP est ajoutée par $inc, et la date du dernier message est
// lue ET mise à jour dans la même opération : parmi plusieurs messages arrivés en même temps,
// un seul obtient de l'XP.

const DELAI_ENTRE_MESSAGES_S = 10;

// Tirage de base : de 1 à 50 XP.
function tirageXp() {
  return Math.floor(Math.random() * 50) + 1;
}

// Gain d'un message : tirage × multiplicateur (rôles, week-end), puis boost acheté en boutique
// tant qu'il est actif. Le tirage peut être fixé (tests).
function calculerGain({ multiplicateur = 1, boostJusqua, boostMultiplicateur, maintenant, tirage = tirageXp() }) {
  let gain = tirage * multiplicateur;
  if (boostJusqua && new Date(boostJusqua) > maintenant) gain *= boostMultiplicateur || 2;
  return Math.round(gain);
}

/**
 * Ajoute de l'XP et de l'XP de carrière à un membre existant.
 * @returns le document après ajout, ou null si le membre n'existe pas
 */
function ajouterXp(modele, { userID, serverID, xp }) {
  return modele.findOneAndUpdate({ userID, serverID }, { $inc: { xp, careerXP: xp, semaineXP: xp } }, { returnDocument: 'after' });
}

/**
 * Ajoute des secondes de vocal. Ne crée pas le membre s'il n'existe pas.
 * jusquA (optionnel) : instant jusqu'auquel le temps est compté. Il est écrit dans la même opération que le temps,
 * pour que le bot sache, après un redémarrage, où reprendre sans compter deux fois ni perdre de temps.
 */
function ajouterTempsVocal(modele, { userID, serverID, secondes, jusquA }) {
  const maj = { $inc: { voiceTime: secondes, semaineVocal: secondes } };
  if (jusquA) maj.$set = { vocalCreditedAt: jusquA };
  return modele.updateOne({ userID, serverID }, maj);
}

/**
 * Enregistre un message : compteur, date du dernier message (mise à jour à chaque message, comme avant)
 * et, si le délai depuis le message précédent est écoulé, XP. Le membre est créé au premier message.
 * @param modele modèle Mongoose des niveaux (models/experience.js)
 * @returns {Promise<{gain: number, utilisateur: object|null}>}
 *   gain : XP obtenue avec ce message (0 si le délai n'est pas écoulé)
 *   utilisateur : document après gain, ou null s'il n'y a pas eu de gain
 */
async function enregistrerMessage(modele, { userID, serverID, username, serverName, maintenant, multiplicateur = 1, tirage = tirageXp() }) {
  // Le document rendu est celui d'AVANT l'opération : il donne la date du message précédent.
  // null = le membre n'existait pas, il vient d'être créé.
  const avant = await modele.findOneAndUpdate(
    { userID, serverID },
    {
      $inc: { messageCount: 1, semaineMessages: 1 },
      $set: { lastMessageDate: maintenant, serverName },
      $setOnInsert: { username },
    },
    { upsert: true, returnDocument: 'before', setDefaultsOnInsert: true }
  );

  if (!avant) {
    // Premier message sur ce serveur : XP de départ, sans délai et sans boost (comme avant).
    const depart = Math.round(tirage * multiplicateur);
    return { gain: depart, utilisateur: await ajouterXp(modele, { userID, serverID, xp: depart }) };
  }

  const derniere = avant.lastMessageDate || maintenant;
  const secondes = (maintenant.getTime() - derniere.getTime()) / 1000;
  if (secondes < DELAI_ENTRE_MESSAGES_S) return { gain: 0, utilisateur: null };

  const gain = calculerGain({
    multiplicateur,
    boostJusqua: avant.boostXpJusqua,
    boostMultiplicateur: avant.boostXpMultiplicateur,
    maintenant,
    tirage,
  });
  return { gain, utilisateur: await ajouterXp(modele, { userID, serverID, xp: gain }) };
}

module.exports = { DELAI_ENTRE_MESSAGES_S, calculerGain, ajouterXp, ajouterTempsVocal, enregistrerMessage };
