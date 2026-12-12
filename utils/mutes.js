"use strict";
// Fin des mutes : la date de fin est enregistrée au casier (warning.muteEnd). Un passage régulier libère les membres
// dont la date est passée et efface leur casier. Rien n'est gardé en mémoire : un redémarrage ne fait donc rien perdre.
const { journaliserErreur } = require("./erreurs");
const Warning = require("../models/warns");

const NOM_ROLE_MUTED = "丨𝐌uted";
const LIMITE_PASSAGE = 100;

// Retire le rôle de mute au membre, puis supprime le rôle s'il ne sert plus à personne.
async function retirerRoleMute(guilde, idMembre) {
  const role = guilde.roles.cache.find((r) => r.name === NOM_ROLE_MUTED);
  if (!role) return;
  const membre = await guilde.members.fetch(idMembre).catch(() => null);
  if (membre) await membre.roles.remove(role).catch(journaliserErreur("mutes : retrait du rôle de mute"));
  const encoreUtilise = guilde.members.cache.some((m) => m.roles.cache.has(role.id));
  if (!encoreUtilise) await role.delete().catch(journaliserErreur("mutes : suppression du rôle inutilisé"));
}

// Un passage : chaque mute terminé est levé, et son casier effacé comme le faisait l'ancien minuteur.
// Le casier n'est effacé que s'il porte encore la même date de fin : une nouvelle sanction entre-temps le garde.
async function libererMutesEchus(bot, maintenant = Date.now()) {
  const echus = await Warning.find({ muteEnd: { $lte: new Date(maintenant) } }).limit(LIMITE_PASSAGE).lean();
  for (const casier of echus) {
    const guilde = bot.guilds.cache.get(casier.guildId);
    if (guilde) {
      await retirerRoleMute(guilde, casier.userId)
        .catch((erreur) => console.error("[MUTE] Fin de mute :", erreur?.message ?? erreur));
    }
    await Warning.deleteOne({ _id: casier._id, muteEnd: casier.muteEnd });
  }
  return echus.length;
}

module.exports = { NOM_ROLE_MUTED, libererMutesEchus };
