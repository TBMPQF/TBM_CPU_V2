// Bingo : choix du salon, activation, désactivation et réinitialisation de l'annonce.
// Le dispatch reste dans Events/interactionCreate.js : ce module ne contient que les actions.
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require("discord.js");
const Bingo = require("../models/bingo");
const ServerConfig = require("../models/serverConfig");
const { ETAT_DB, intervalleAleatoire } = require("../bingoFunctions");

// Fonction pour le bingo
const VISUAL_STATUS = {
  ACTIF: '𝐀𝐂𝐓𝐈𝐅',
  INACTIF: '𝐈𝐍𝐀𝐂𝐓𝐈𝐅',
};
function replaceLine(desc, label, lineValue) {
  const lines = (desc || "").split("\n");
  const idx = lines.findIndex(l => l.trim().toLowerCase().startsWith(label.toLowerCase() + " :"));
  const newLine = `${label} : ${lineValue}`;
  if (idx >= 0) {
    lines[idx] = newLine;
  } else {
    lines.push(newLine);
  }
  return lines.join("\n");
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
function removeLineByLabel(desc, label) {
  return (desc || "").split("\n")
    .filter(l => !l.trim().toLowerCase().startsWith(label.toLowerCase() + " :"))
    .join("\n");
}
function setStatusLine(desc, statusText) {
  const lines = (desc || "").split("\n");
  const filtered = lines.filter(l => !/^\s*(ACTIF|INACTIF|𝐀𝐂𝐓𝐈𝐅|𝐈𝐍𝐀𝐂𝐓𝐈𝐅)\s*$/u.test(l));

  while (filtered.length && filtered[filtered.length - 1].trim() === "") filtered.pop();

  filtered.push("");
  filtered.push(statusText);

  return filtered.join("\n");
}
function applyNextBingoFooterNoTs(embed, bingoDoc) {
  const ETAT_DB_LOCAL = (typeof ETAT_DB !== "undefined")
    ? ETAT_DB
    : { ACTIF: '𝐀𝐂𝐓𝐈𝐅', INACTIF: '𝐈𝐍𝐀𝐂𝐓𝐈𝐅' };

  const actif = ((bingoDoc?.etat || '').trim() === ETAT_DB_LOCAL.ACTIF);

  if (actif && bingoDoc?.nextBingoTime) {
    const d = new Date(bingoDoc.nextBingoTime);
    const when = new Intl.DateTimeFormat('fr-FR', {
      weekday: 'short', day: '2-digit', month: 'long',
      hour: '2-digit', minute: '2-digit',
      timeZone: 'Europe/Paris',
    }).format(d);

    return embed
      .setFooter({
        text: `◟𝐏rochain bingo : ${when}`,
      })
  }

  return embed
}


async function choisirSalonBingo(interaction) {
  await interaction.deferUpdate();

  let secondsRemaining = 60;
  const originalContent = "🙏🏻丨𝐑éponds avec **l’ID** du salon pour le 𝐁ingo (clic droit → Copier l'identifiant).";
  const promptMsg = await interaction.channel.send(`${originalContent} ***${secondsRemaining}s***`);

  const timer = setInterval(() => {
    secondsRemaining--;
    if (secondsRemaining > 0) promptMsg.edit(`${originalContent} ***${secondsRemaining}s***`).catch(() => {});
    else clearInterval(timer);
  }, 1000);

  const collector = interaction.channel.createMessageCollector({
    filter: (m) => m.author.id === interaction.user.id,
    time: 60000,
    max: 1,
  });

  collector.on('collect', async (m) => {
    clearInterval(timer);
    const channelId = m.content.trim();
    let channel = interaction.guild.channels.cache.get(channelId)
      || await interaction.guild.channels.fetch(channelId).catch(() => null)
      || await interaction.client.channels.fetch(channelId).catch(() => null);

    if (!channel) {
      await interaction.followUp({ content: "😵丨𝐒alon invalide.", flags: MessageFlags.Ephemeral });
      return;
    }

    await ServerConfig.updateOne(
      { serverID: interaction.guild.id },
      { $set: { bingoChannelID: channel.id, bingoChannelName: channel.name } },
      { upsert: true }
    );
    await Bingo.updateOne(
      { serverID: interaction.guild.id },
      {
        $set: { serverName: interaction.guild.name, bingoChannelName: channel.name },
        $setOnInsert: { lastBingoTime: null, nextBingoTime: null, etat: ETAT_DB.INACTIF }
      },
      { upsert: true }
    );

    const baseEmbed = interaction.message.embeds?.[0];
    const prev = baseEmbed?.data || {};
    const newDesc = replaceLine(prev.description || "", "𝐒alon actuel", `\`${channel.name}\``);
    const newEmbed = new EmbedBuilder(prev).setDescription(newDesc);

    const bingoDoc = await Bingo.findOne({ serverID: interaction.guild.id }).lean();
    const isActive = ((bingoDoc?.etat || '').trim()) === ETAT_DB.ACTIF;

    const primaryBtn = new ButtonBuilder()
      .setCustomId(isActive ? 'BINGO_DISABLE' : 'BINGO_PUSH')
      .setLabel(isActive ? '𝐃ésactiver' : '𝐀ctiver')
      .setStyle(isActive ? ButtonStyle.Danger : ButtonStyle.Primary);

    if (!isActive) primaryBtn.setEmoji('✔️');

    const row = new ActionRowBuilder().addComponents(
      primaryBtn,
      new ButtonBuilder()
        .setCustomId('BINGO_BUTTON')
        .setEmoji("📝")
        .setLabel('𝐌odifier 𝐒alon')
        .setStyle(ButtonStyle.Secondary)
    );

    await interaction.message.edit({ embeds: [newEmbed], components: [row] }).catch(() => {});
    await interaction.followUp({ content: `🤘丨𝐒alon mis à jour : **${channel.name}**.`, flags: MessageFlags.Ephemeral });

    m.delete().catch(() => {});
    promptMsg.delete().catch(() => {});
  });

  collector.on('end', async (_c, reason) => {
    if (reason === 'time') await interaction.followUp({ content: '⏳ | Temps écoulé pour la réponse.', flags: MessageFlags.Ephemeral });
    clearInterval(timer);
    promptMsg.delete().catch(() => {});
  });
}

async function activerBingo(interaction) {
  const channel = await resolveBingoChannel(interaction);
  if (!channel) {
    return interaction.reply({
      content: "Salon non enregistré. Clique d’abord sur **Modifier le salon** et choisis un salon valide.",
      flags: MessageFlags.Ephemeral
    });
  }

  let bingoDoc = await Bingo.findOneAndUpdate(
    { serverID: interaction.guild.id },
    {
      $set: {
        serverName: interaction.guild.name,
        bingoChannelName: channel.name,
        etat: ETAT_DB.ACTIF
      },
      $setOnInsert: { lastBingoTime: null, nextBingoTime: null }
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  const now = Date.now();
  const nextTs = bingoDoc.nextBingoTime ? new Date(bingoDoc.nextBingoTime).getTime() : 0;
  if (!nextTs || nextTs <= now) {
    const delay = intervalleAleatoire(2, 5);
    const next = new Date(now + delay);
    bingoDoc.nextBingoTime = next;
    await bingoDoc.save();
  }

  const baseEmbed = interaction.message.embeds?.[0];

  const VISUAL_STATUS_LOCAL = (typeof VISUAL_STATUS !== "undefined")
    ? VISUAL_STATUS
    : { ACTIF: '𝐀𝐂𝐓𝐈𝐅', INACTIF: '𝐈𝐍𝐀𝐂𝐓𝐈𝐅' };

  let desc = baseEmbed?.description || "";
  desc = setStatusLine(desc, VISUAL_STATUS_LOCAL.ACTIF);
  desc = removeLineByLabel(desc, "◟𝐏rochain bingo");
  desc = replaceLine(desc, "𝐒alon actuel", `\`${channel.name}\``);

  let newEmbed = new EmbedBuilder(baseEmbed?.data || {}).setDescription(desc);
  newEmbed = applyNextBingoFooterNoTs(newEmbed, bingoDoc, interaction.guild);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('BINGO_DISABLE').setLabel('𝐃ésactiver').setStyle(ButtonStyle.Danger),        // pas d’emoji
    new ButtonBuilder().setCustomId('BINGO_BUTTON').setEmoji("📝").setLabel('𝐌odifier 𝐒alon').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('BINGO_DESAC').setEmoji("❌").setLabel('𝐑éinitialiser').setStyle(ButtonStyle.Danger)
  );

  await interaction.update({ embeds: [newEmbed], components: [row] });
}

async function desactiverBingo(interaction) {
  await Bingo.findOneAndUpdate(
    { serverID: interaction.guild.id },
    { $set: { etat: ETAT_DB.INACTIF, nextBingoTime: null, serverName: interaction.guild.name } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  const baseEmbed = interaction.message.embeds?.[0];
  const prev = baseEmbed?.data || {};
  let desc = baseEmbed?.description || "";
  desc = setStatusLine(desc, VISUAL_STATUS.INACTIF);
  desc = removeLineByLabel(desc, "◟𝐏rochain bingo");

  let newEmbed = new EmbedBuilder(prev).setDescription(desc);
  newEmbed = newEmbed.setFooter(null).setTimestamp(null);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('BINGO_PUSH').setEmoji("✔️").setLabel('𝐀ctiver').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('BINGO_BUTTON').setEmoji("📝").setLabel('𝐌odifier 𝐒alons').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('BINGO_DESAC').setEmoji("❌").setLabel('𝐑éinitialiser').setStyle(ButtonStyle.Danger)
  );

  await interaction.update({ embeds: [newEmbed], components: [row] });
}

async function reinitialiserBingo(interaction) {
  // Mettre à jour la configuration du bingo pour ce serveur
  Bingo.findOneAndUpdate({ serverID: interaction.guild.id }, { 
      etat: 'INACTIF', 
      nextBingoTime: null,
      bingoChannelName: null
  }, { new: true }).then(updatedBingoConfig => {
      if (updatedBingoConfig) {
          interaction.reply({content: '丨𝐋e \`𝐁ingo\` a été désactivé et le prochain temps de bingo enlevé.',  flags: MessageFlags.Ephemeral });
      } else {
          interaction.reply({ content: 'Configuration du bingo introuvable pour ce serveur.', flags: MessageFlags.Ephemeral });
      }
  }).catch(error => {
      console.error('Erreur lors de la mise à jour du statut du bingo:', error);
      interaction.reply({ content: 'Une erreur s\'est produite lors de la désactivation du bingo.', flags: MessageFlags.Ephemeral });
  });

  // Mettre à jour la configuration du serveur pour enlever le salon du bingo
  ServerConfig.findOneAndUpdate({ serverID: interaction.guild.id }, { 
      bingoChannelID: null, 
      bingoChannelName: null 
  }, { new: true }).catch(error => {
      console.error('Erreur lors de la mise à jour de la configuration du serveur:', error);
  });
}

module.exports = { choisirSalonBingo, activerBingo, desactiverBingo, reinitialiserBingo };
