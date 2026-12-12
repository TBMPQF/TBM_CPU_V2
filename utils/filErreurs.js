// Fil « ERROR » du salon Log : un seul rapport d'erreurs, mis à jour toutes les 5 heures.
// Chaque passage modifie le rapport précédent au lieu d'en poster un nouveau, et supprime les autres messages
// du bot : le fil ne se remplit pas.
const { EmbedBuilder } = require("discord.js");
const { pause, DELAI_ENTRE_APPELS_MS } = require("./cadence");
const { enGras } = require("./typographie");
const { formaterRapport, journaliserErreur } = require("./erreurs");

const NOM_FIL = "ERROR";
const SUPPRESSION_GROUPEE_MAX_MS = 14 * 24 * 60 * 60 * 1000; // Discord ne supprime en groupe que les messages de moins de 14 jours
const AUTO_ARCHIVAGE_MINUTES = 10080; // une semaine d'inactivité avant archivage du fil
const TAILLE_PAGE = 100;
const PAGES_MAX = 50;

// Retrouve le fil ERROR du salon Log, qu'il soit actif ou archivé.
async function trouverFilErreurs(salonLog) {
  const actifs = await salonLog.threads.fetchActive().catch(() => null);
  const archives = await salonLog.threads.fetchArchived().catch(() => null);
  const fils = [...(actifs?.threads?.values() ?? []), ...(archives?.threads?.values() ?? [])];
  return fils.find((fil) => fil.name === NOM_FIL) ?? null;
}

// Retrouve le fil ERROR du salon Log, ou le crée s'il n'existe pas encore.
async function assurerFilErreurs(salonLog) {
  const existant = await trouverFilErreurs(salonLog);
  if (existant) return existant;

  return salonLog.threads.create({
    name: NOM_FIL,
    autoArchiveDuration: AUTO_ARCHIVAGE_MINUTES,
    reason: "Fil des erreurs du bot",
  });
}

function construireRapport(entrees) {
  return new EmbedBuilder()
    .setColor(entrees.length > 0 ? "#f04747" : "#43b581")
    .setTitle(`🛠️丨${enGras("Rapport d'erreurs")}`)
    .setDescription(formaterRapport(entrees))
    .setFooter({ text: `${entrees.length} erreur(s) sur les 5 dernières heures` })
    .setTimestamp();
}

// Tous les messages du bot dans le fil, du plus récent au plus ancien.
async function messagesDuBot(fil, botId) {
  const messages = [];
  let avant = null;
  for (let page = 0; page < PAGES_MAX; page++) {
    const lot = await fil.messages.fetch(avant ? { limit: TAILLE_PAGE, before: avant } : { limit: TAILLE_PAGE });
    messages.push(...lot.filter((m) => m.author.id === botId).values());
    if (lot.size < TAILLE_PAGE) break;
    avant = lot.last().id;
  }
  return messages;
}

// Supprime les messages : ceux de moins de 14 jours en groupe, les plus anciens un par un.
async function supprimerMessages(fil, messages, maintenant = Date.now()) {
  const recents = messages.filter((m) => maintenant - m.createdTimestamp < SUPPRESSION_GROUPEE_MAX_MS);
  const anciens = messages.filter((m) => maintenant - m.createdTimestamp >= SUPPRESSION_GROUPEE_MAX_MS);

  if (recents.length === 1) {
    await recents[0].delete().catch(journaliserErreur("rapport d'erreurs : suppression de l'ancien message"));
  } else {
    for (let i = 0; i < recents.length; i += TAILLE_PAGE) {
      await fil.bulkDelete(recents.slice(i, i + TAILLE_PAGE), true);
    }
  }

  for (const message of anciens) {
    await message.delete().catch(journaliserErreur("rapport d'erreurs : suppression des anciens messages"));
    await pause(DELAI_ENTRE_APPELS_MS);
  }
}

// Publie le rapport dans le fil ERROR : le rapport précédent est modifié, les autres messages du bot sont supprimés.
async function publierRapportErreurs(salonLog, entrees, botId, maintenant = Date.now()) {
  const fil = await assurerFilErreurs(salonLog);
  if (fil.archived) await fil.setArchived(false).catch(journaliserErreur("rapport d'erreurs : désarchivage du fil")); // un message ne se modifie pas dans un fil archivé

  const messages = await messagesDuBot(fil, botId);
  const embeds = [construireRapport(entrees)];

  // Le plus récent est modifié. S'il ne peut pas l'être (supprimé à la main, par exemple), on en poste un nouveau.
  let rapport = messages.length > 0 ? await messages[0].edit({ embeds }).catch(() => null) : null;
  if (!rapport) rapport = await fil.send({ embeds });

  await supprimerMessages(fil, messages.filter((m) => m.id !== rapport.id), maintenant);
  return fil;
}

// Au démarrage du bot : ne garde que le rapport le plus récent du bot dans le fil, sans en poster un nouveau.
// Les rapports des redémarrages précédents disparaissent ainsi tout de suite, sans attendre le prochain passage.
async function nettoyerRapportsErreurs(salonLog, botId, maintenant = Date.now()) {
  const fil = await trouverFilErreurs(salonLog);
  if (!fil) return;

  const messages = await messagesDuBot(fil, botId);
  await supprimerMessages(fil, messages.slice(1), maintenant);
}

module.exports = {
  NOM_FIL,
  assurerFilErreurs,
  construireRapport,
  nettoyerRapportsErreurs,
  publierRapportErreurs,
};
