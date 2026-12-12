// Modération automatique : mute pour spam de mentions globales, et anti-raid (bannissement des comptes récents).
const { journaliserErreur } = require("./erreurs");
const ServerConfig = require("../models/serverConfig");
const { pause } = require("./cadence");
const { enGras } = require("./typographie");
const { identifiantsARannir } = require("./detecteurs");
const { journalActif } = require("./journal");

const DUREE_MUTE_MENTIONS_MS = 60 * 60 * 1000;
const SECONDES_SUPPRESSION_RAID = 7 * 24 * 60 * 60; // maximum accepté par Discord
const DELAI_ENTRE_BANS_MS = 500;
const AUCUNE_MENTION = { parse: [] };

// Écrit dans le salon de logs du serveur, s'il est configuré et si le journal « cle » n'a pas été coupé dans /setconfig.
async function journaliser(guild, texte, cle) {
  try {
    const conf = await ServerConfig.findOne({ serverID: guild.id });
    if (!conf || !conf.logChannelID || !journalActif(conf, cle)) return;
    const salon = guild.channels.cache.get(conf.logChannelID);
    if (salon) await salon.send({ content: texte, allowedMentions: AUCUNE_MENTION });
  } catch (erreur) {
    console.error("[MODERATION] Journal impossible :", erreur);
  }
}

// Spam de mentions globales : mute Discord d'une heure (échoue si le bot ne peut pas modérer ce membre).
async function muterSpamMentions(message) {
  const membre = message.member;
  const muteOk = await membre
    .timeout(DUREE_MUTE_MENTIONS_MS, "Spam de mentions globales")
    .then(() => true, () => false);

  if (!muteOk) {
    await journaliser(
      message.guild,
      `⚠️ Spam de mentions globales de ${membre.user.username} : mute impossible (permissions ou rôle trop haut).`,
      "mutesSpam"
    );
    return;
  }

  await message.channel
    .send({
      content: `🔇丨${enGras(`${membre.displayName} est muté pendant 1 heure pour spam de mentions globales.`)}`,
      allowedMentions: AUCUNE_MENTION,
    })
    .catch(journaliserErreur("modération : message de mute"));
  await journaliser(message.guild, `🔇 ${membre.user.username} est muté 1 heure : spam de mentions globales.`, "mutesSpam");
}

// Vague d'arrivées : les comptes récents sont bannis et leurs messages des 7 derniers jours supprimés.
// Renvoie true si le membre qui vient d'arriver a été banni.
async function traiterArriveeAntiRaid(member) {
  const aBannir = identifiantsARannir(member.guild.id, {
    id: member.id,
    dateCreationCompte: member.user.createdTimestamp,
  });
  if (aBannir.length === 0) return false;

  let membreBanni = false;
  for (const id of aBannir) {
    const banOk = await member.guild.bans
      .create(id, {
        deleteMessageSeconds: SECONDES_SUPPRESSION_RAID,
        reason: "Anti-raid : compte récent arrivé pendant une vague d'arrivées",
      })
      .then(() => true, () => false);

    if (id === member.id) membreBanni = banOk;
    await pause(DELAI_ENTRE_BANS_MS);
  }

  await journaliser(
    member.guild,
    `🛡️ Anti-raid : ${aBannir.length} compte(s) récent(s) banni(s), leurs messages récents supprimés.`,
    "antiRaid"
  );
  return membreBanni;
}

module.exports = { muterSpamMentions, traiterArriveeAntiRaid, DUREE_MUTE_MENTIONS_MS };
