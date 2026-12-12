const { EmbedBuilder, ChannelType } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const User = require("../models/experience");
const messagesRandom = require("../models/messageRandom");
// Modèles chargés directement : un chemin faux fait échouer le démarrage, au lieu de désactiver le nettoyage en silence.
const SearchMateMessage = require("../models/searchMate");
const Suggestion = require("../models/suggestion");
const VocalChannel = require("../models/vocalGames");
const Warning = require("../models/warns");
const ApexStats = require("../models/apexStats");
const TwitchStreamers = require("../models/TwitchStreamers");
const { ticketsOuvertsDe, fermerTicket } = require("../utils/tickets");
const { journalActif } = require("../utils/journal");

async function silent(promise) {
  try { return await promise; } catch { return null; }
}
function now() { return new Date(); }

async function cleanupSearchMate(member, bot) {
  const docs = await silent(SearchMateMessage.find({ userId: member.id, guildId: member.guild.id })) || [];
  for (const doc of docs) {
    const ch = bot.channels.cache.get(doc.channelId);
    if (ch) {
      const msg = await silent(ch.messages.fetch(doc.messageId));
      if (msg) await silent(msg.delete());
    }
  }
  await silent(SearchMateMessage.deleteMany({ userId: member.id, guildId: member.guild.id }));
}
async function cleanupSuggestions(member) {
  await silent(Suggestion.deleteMany({ userID: member.id, serverID: member.guild.id }));
}
// Les tickets ouverts par le membre sont fermés comme les autres : le transcript part dans les logs avant la suppression du salon.
async function cleanupTickets(member) {
  for (const salon of ticketsOuvertsDe(member.guild, member.id)) {
    await silent(fermerTicket(salon, { par: null, raison: "Suppression automatique : membre parti du serveur." }));
  }
}
// Les salons vocaux créés par le membre (recherche de partenaires) disparaissent avec lui.
async function cleanupVocals(member, bot) {
  const docs = await silent(VocalChannel.find({ userId: member.id, guildId: member.guild.id })) || [];
  for (const doc of docs) {
    const ch = bot.channels.cache.get(doc.channelId);
    if (ch && ch.type === ChannelType.GuildVoice) {
      await silent(ch.delete("Suppression auto (créateur parti du serveur)."));
    }
  }
  await silent(VocalChannel.deleteMany({ userId: member.id, guildId: member.guild.id }));
}
async function cleanupWarns(member) {
  await silent(Warning.deleteMany({ userId: member.id, guildId: member.guild.id }));
}
async function cleanupApexStats(member) {
  await silent(ApexStats.deleteMany({ discordId: member.id }));
}
async function cleanupTwitchLink(member) {
  await silent(TwitchStreamers.deleteMany({ discordUserID: member.id, serverID: member.guild.id }));
}

module.exports = {
  name: "guildMemberRemove",
  async execute(member, bot) {
    const serverConfig = await ServerConfig.findOne({ serverID: member.guild.id });
    if (!serverConfig) return;

    let userDoc = null;
    try {
      userDoc = await User.findOneAndDelete({
        serverID: member.guild.id,
        userID: member.user.id,
      });
    } catch {}

    await Promise.allSettled([
      cleanupSearchMate(member, bot),
      cleanupSuggestions(member),
      cleanupTickets(member),
      cleanupVocals(member, bot),
      cleanupWarns(member),
      cleanupApexStats(member),
      cleanupTwitchLink(member),
    ]);

    if (!serverConfig.logChannelID || !journalActif(serverConfig, "departs")) return;

    let timeOnServer = "`PAS DÉFINI`";
    if (userDoc?.joinedAt) {
      const diff = now() - userDoc.joinedAt;
      const d = Math.floor(diff / (24 * 60 * 60 * 1000));
      const h = Math.floor((diff % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
      const m = Math.floor((diff % (60 * 60 * 1000)) / (60 * 1000));
      const s = Math.floor((diff % (60 * 1000)) / 1000);

      const parts = [];
      if (d > 0) parts.push(`${d} jour${d > 1 ? "s" : ""}`);
      if (h > 0) parts.push(`${h} heure${h > 1 ? "s" : ""}`);
      if (m > 0) parts.push(`${m} minute${m > 1 ? "s" : ""}`);
      parts.push(`${s} seconde${s > 1 ? "s" : ""}`);
      timeOnServer = parts.join(", ").replace(/,([^,]*)$/, " et$1");
    }

    const departureMessage = messagesRandom.departures[
      Math.floor(Math.random() * messagesRandom.departures.length)
    ]
      .replace("<USER_NAME>", member.user.username)
      .replace("<TIME>", timeOnServer);

    const embed = new EmbedBuilder()
      .setAuthor({
        name: member.user.username,
        iconURL: member.user.displayAvatarURL({ dynamic: true })
      })
      .setTitle("𝐋egende 𝐏erdue丨🥀")
      .setDescription(departureMessage)
      .setColor("Red")
      .setTimestamp()
      .setFooter({ text: "Adieu." });

    const logChannel = bot.channels.cache.get(serverConfig.logChannelID);
    if (logChannel) await silent(logChannel.send({ embeds: [embed] }));
  },
};
