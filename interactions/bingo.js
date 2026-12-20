// Bingo : réglages et actions depuis l'écran Bingo de /setconfig. Le dispatch reste dans Events/interactionCreate.js.
// Chaque action enregistre son changement, puis redessine l'écran avec construireEcranBingo : tout se lit dans la base.
const { journaliserErreur } = require("../utils/erreurs");
const { MessageFlags } = require("discord.js");
const Bingo = require("../models/bingo");
const ServerConfig = require("../models/serverConfig");
const { generateNextAllowedBingo, lancerJeuBingo, mancheEnCours } = require("../bingoFunctions");
const { ETAT_DB, INDICES, CYCLES, lireReglages, intervalleFrequence, valeurSuivante } = require("../utils/bingoReglages");
const { construireEcranBingo } = require("../utils/bingoEcran");
const { menuSalon } = require("../utils/saisies");

// Le menu du salon garde l'identifiant du panneau : il est retrouvé pour afficher le nouveau salon.
const PREFIXE_SALON_BINGO = "BINGO_SALON_SELECT_";
// Les boutons de réglage ont un identifiant BINGO_REGLAGE_<clé> : la clé dit quel réglage tourne.
const PREFIXE_REGLAGE = "BINGO_REGLAGE_";

function repondreEphemere(interaction, contenu) {
  return interaction.reply({ content: contenu, flags: MessageFlags.Ephemeral });
}

// Écran relu dans la base. Le salon peut être passé directement quand il vient d'être enregistré.
async function ecranBingo(guild, serverConfig) {
  const config = serverConfig ?? (await ServerConfig.findOne({ serverID: guild.id }).lean());
  const bingoDoc = await Bingo.findOne({ serverID: guild.id }).lean();
  return construireEcranBingo({ serverConfig: config, bingoDoc });
}

async function resolveBingoChannel(interaction) {
  const cfg = await ServerConfig.findOne({ serverID: interaction.guild.id });
  const byId = cfg?.bingoChannelID;
  const byName = (await Bingo.findOne({ serverID: interaction.guild.id }))?.bingoChannelName;

  let channel = null;
  // 1) guild cache
  if (byId) channel = interaction.guild.channels.cache.get(byId) || null;
  // 2) guild fetch
  if (!channel && byId) channel = await interaction.guild.channels.fetch(byId).catch(() => null);
  // 3) client fetch (au cas où)
  if (!channel && byId) channel = await interaction.client.channels.fetch(byId).catch(() => null);
  // 4) fallback par nom
  if (!channel && byName) {
    channel = interaction.guild.channels.cache.find(c => c.name === byName) || null;
    if (!channel) {
      const all = await interaction.guild.channels.fetch().catch(() => null);
      if (all) channel = [...all.values()].find(c => c.name === byName) || null;
    }
    // si on l'a trouvé par nom, réécrire l'ID en BDD
    if (channel) {
      await ServerConfig.updateOne(
        { serverID: interaction.guild.id },
        { $set: { bingoChannelID: channel.id, bingoChannelName: channel.name } },
        { upsert: true }
      );
      await Bingo.updateOne(
        { serverID: interaction.guild.id },
        { $set: { bingoChannelName: channel.name, serverName: interaction.guild.name } },
        { upsert: true }
      );
    }
  }

  return channel; // peut être null
}

// Étape 1 : le salon se choisit dans un menu. L'identifiant du panneau est gardé dans le menu, pour le mettre à jour ensuite.
async function choisirSalonBingo(interaction) {
  return interaction.reply({
    content: "🙏🏻丨𝐂hoisis le salon du 𝐁ingo dans le menu ci-dessous.",
    components: [menuSalon(PREFIXE_SALON_BINGO + interaction.message.id, "Salon du Bingo")],
    flags: MessageFlags.Ephemeral,
  });
}

// Étape 2 : le salon est enregistré, puis le panneau (s'il est encore accessible) affiche le nouveau salon.
async function enregistrerSalonBingo(interaction) {
  const idSalon = interaction.values[0];
  const salon = interaction.guild.channels.cache.get(idSalon) || await interaction.guild.channels.fetch(idSalon).catch(() => null);
  if (!salon) {
    return interaction.update({ content: "😵丨𝐒alon invalide.", components: [] });
  }

  await ServerConfig.updateOne(
    { serverID: interaction.guild.id },
    { $set: { bingoChannelID: salon.id, bingoChannelName: salon.name } },
    { upsert: true }
  );
  await Bingo.updateOne(
    { serverID: interaction.guild.id },
    {
      $set: { serverName: interaction.guild.name, bingoChannelName: salon.name },
      $setOnInsert: { lastBingoTime: null, nextBingoTime: null, etat: ETAT_DB.INACTIF }
    },
    { upsert: true }
  );

  const panneau = await interaction.channel?.messages.fetch(interaction.customId.slice(PREFIXE_SALON_BINGO.length)).catch(() => null);
  if (panneau) {
    await panneau.edit(await ecranBingo(interaction.guild, { bingoChannelName: salon.name })).catch(journaliserErreur("bingo : mise à jour du panneau"));
  }
  return interaction.update({ content: `🤘丨𝐒alon mis à jour : **${salon.name}**.`, components: [] });
}

// Active le bingo : la prochaine manche est planifiée selon la fréquence réglée.
async function activerBingo(interaction) {
  const channel = await resolveBingoChannel(interaction);
  if (!channel) {
    return interaction.reply({
      content: "Salon non enregistré. Clique d’abord sur **Modifier salon** et choisis un salon valide.",
      flags: MessageFlags.Ephemeral
    });
  }

  const bingoDoc = await Bingo.findOneAndUpdate(
    { serverID: interaction.guild.id },
    {
      $set: {
        serverName: interaction.guild.name,
        bingoChannelName: channel.name,
        etat: ETAT_DB.ACTIF
      },
      $setOnInsert: { lastBingoTime: null, nextBingoTime: null }
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  ).lean();

  const nextTs = bingoDoc?.nextBingoTime ? new Date(bingoDoc.nextBingoTime).getTime() : 0;
  if (!nextTs || nextTs <= Date.now()) {
    const { min, max } = intervalleFrequence(lireReglages(bingoDoc).frequence);
    await Bingo.updateOne(
      { serverID: interaction.guild.id },
      { $set: { nextBingoTime: generateNextAllowedBingo(min, max) } }
    );
  }

  return interaction.update(await ecranBingo(interaction.guild));
}

async function desactiverBingo(interaction) {
  await Bingo.updateOne(
    { serverID: interaction.guild.id },
    { $set: { etat: ETAT_DB.INACTIF, nextBingoTime: null, serverName: interaction.guild.name } },
    { upsert: true, setDefaultsOnInsert: true }
  );
  return interaction.update(await ecranBingo(interaction.guild));
}

// Désactive le bingo et retire son salon. Les réglages et l'historique sont gardés.
async function reinitialiserBingo(interaction) {
  const serveurID = interaction.guild.id;
  await Bingo.updateOne(
    { serverID: serveurID },
    { $set: { etat: ETAT_DB.INACTIF, nextBingoTime: null, bingoChannelName: null } },
    { upsert: true, setDefaultsOnInsert: true }
  ).catch(journaliserErreur("bingo : réinitialisation"));
  await ServerConfig.updateOne(
    { serverID: serveurID },
    { $set: { bingoChannelID: null, bingoChannelName: null } }
  ).catch(journaliserErreur("bingo : salon retiré"));

  return interaction.update({
    ...(await ecranBingo(interaction.guild, { bingoChannelName: null })),
    content: "🔄丨𝐋e 𝐁ingo est désactivé et son salon est retiré.",
  });
}

// Lance une manche tout de suite (test ou événement). Refusé si le bingo est désactivé, sans salon, ou si une manche tourne déjà.
async function lancerBingoManuel(interaction) {
  const serveurID = interaction.guild.id;
  const bingoDoc = await Bingo.findOne({ serverID: serveurID }).lean();
  if ((bingoDoc?.etat || "").trim() !== ETAT_DB.ACTIF) {
    return repondreEphemere(interaction, "Active le bingo avant de lancer une manche.");
  }
  if (mancheEnCours(serveurID)) {
    return repondreEphemere(interaction, "Une manche est déjà en cours sur ce serveur.");
  }
  const channel = await resolveBingoChannel(interaction);
  if (!channel) {
    return repondreEphemere(interaction, "Salon non enregistré. Clique d’abord sur **Modifier salon** et choisis un salon valide.");
  }
  lancerJeuBingo(serveurID, interaction.client).catch(journaliserErreur("bingo : manche lancée à la main"));
  return repondreEphemere(interaction, `🎲丨La manche est lancée dans ${channel}.`);
}

// Enregistre des réglages du bingo, puis redessine l'écran avec les valeurs à jour.
async function enregistrerReglages(interaction, champs) {
  await Bingo.updateOne(
    { serverID: interaction.guild.id },
    { $set: { serverName: interaction.guild.name, ...champs } },
    { upsert: true, setDefaultsOnInsert: true }
  );
  return interaction.update(await ecranBingo(interaction.guild));
}

// Liste des indices cochés. Aucun coché = aucun indice pendant la manche.
async function changerIndicesBingo(interaction) {
  const valeurs = interaction.values.filter((valeur) => INDICES.some((indice) => indice.valeur === valeur));
  return enregistrerReglages(interaction, { indices: valeurs });
}

// Bouton de réglage (fréquence, durée, plage ou XP) : passe à la valeur suivante du cycle.
async function cyclerReglageBingo(interaction) {
  const cle = interaction.customId.slice(PREFIXE_REGLAGE.length);
  if (!Object.hasOwn(CYCLES, cle)) {
    return repondreEphemere(interaction, "Ce réglage n'existe pas.");
  }
  const bingoDoc = await Bingo.findOne({ serverID: interaction.guild.id }).lean();
  return enregistrerReglages(interaction, { [cle]: valeurSuivante(cle, lireReglages(bingoDoc)[cle]) });
}

async function changerRoleBingo(interaction) {
  return enregistrerReglages(interaction, { roleID: interaction.values[0] ?? null });
}

async function retirerRoleBingo(interaction) {
  return enregistrerReglages(interaction, { roleID: null });
}

module.exports = {
  choisirSalonBingo,
  activerBingo,
  desactiverBingo,
  reinitialiserBingo,
  enregistrerSalonBingo,
  lancerBingoManuel,
  changerIndicesBingo,
  cyclerReglageBingo,
  changerRoleBingo,
  retirerRoleBingo,
};
