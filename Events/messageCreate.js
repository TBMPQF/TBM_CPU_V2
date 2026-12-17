const {
  ActionRowBuilder,
  ButtonStyle,
  EmbedBuilder,
  ButtonBuilder,
  PermissionsBitField,
} = require("discord.js");
const User = require("../models/experience");
const levelUp = require("../models/levelUp");
const ServerConfig = require("../models/serverConfig");
const { filterMessage } = require('../automod');
const Suggestion = require('../models/suggestion');
const messagesRandom = require('../models/messageRandom');
const { estMessageBoost, repondreBoost } = require("../utils/boost");
const { mentionsGlobalesDeclenchees } = require("../utils/detecteurs");
const { muterSpamMentions } = require("../utils/moderation");
const { configServeur } = require("../utils/configServeur");
const { enregistrerMessage } = require("../utils/experience");
const { traiterCommandePersonnalisee } = require("../utils/commandesPersonnalisees");

// Historique des mentions @everyone / @here, par membre (détection du spam de mentions)
const historiqueMentions = new Map();

module.exports = {
  name: "messageCreate",
  async execute(message, bot) {

    // Message système de boost : remplacé par un message aux couleurs du bot
    if (estMessageBoost(message)) {
      return repondreBoost(message);
    }

    // Récompense message Bump (+25 XP) et compteur de bumps
    function getRandomBumpMessage(userID) {
      const bumpMessages = messagesRandom.bump;
      const randomMessage = bumpMessages[Math.floor(Math.random() * bumpMessages.length)];
      return randomMessage.replace('<USER_MENTION>', `<@${userID}>`);
    }
    if (message.embeds.length > 0 && message.embeds[0].description && message.embeds[0].description.includes('Bump effectué !')) {
      await message.delete();
    
      const userID = message.interaction?.user?.id || message.author.id;
      const serverID = message.guild.id;
    
      try {
        await User.findOneAndUpdate(
          { userID, serverID },
          {
            $inc: { xp: 25, careerXP: 25, bumps: 1 },
          },
          { upsert: true, returnDocument: 'after' }
        );
    
        const serverConfig = await ServerConfig.findOne({ serverID });
        if (serverConfig && serverConfig.implicationsChannelID) {
          const implicationsChannel = message.guild.channels.cache.get(serverConfig.implicationsChannelID);
          if (implicationsChannel) {
            if (serverConfig.lastBumpMessageID) {
              try {
                const lastMessage = await implicationsChannel.messages.fetch(serverConfig.lastBumpMessageID);
                if (lastMessage) await lastMessage.delete();
              } catch (error) {
                console.error("[BUMP] Impossible de supprimer le dernier message de remerciement :", error);
              }
            }
    
            const bumpMessage = getRandomBumpMessage(userID);
            const sentMessage = await implicationsChannel.send(bumpMessage);
    
            serverConfig.lastBumpMessageID = sentMessage.id;
            await serverConfig.save();
          } else {
            console.error("[BUMP] Salon d'implications introuvable !");
          }
        } else {
          console.error("[BUMP] Configuration du serveur introuvable ou salon non configuré !");
        }
      } catch (error) {
        console.error("[XP BUMP] Erreur lors de l'ajout de l'XP ou de l'envoi du message :", error);
      }
    }
    

    if (message.author.bot) return;
    const wasFiltered = await filterMessage(message);
    if (wasFiltered) return;

    // Spam de mentions : @everyone / @here trois fois en 30 secondes = mute d'une heure (les modérateurs sont épargnés)
    if (
      message.mentions.everyone &&
      message.member &&
      !message.member.permissions.has(PermissionsBitField.Flags.ManageMessages) &&
      mentionsGlobalesDeclenchees(historiqueMentions, message.author.id)
    ) {
      await muterSpamMentions(message);
    }

    // Expérience pour chaque message : écriture atomique (voir utils/experience.js)
    const now = new Date();

    // Le membre peut être absent du cache (après un redémarrage) : il n'a alors pas de bonus de rôle.
    const member = message.guild.members.cache.get(message.author.id) ?? message.member ?? null;
    const rolesToCheck = {
      "✨丨𝐄lite 𝐒ecrète": 1.05,
      "🧪丨Twitch Sub T1": 1.1,
      "🧪丨Twitch Sub T2": 1.2,
      "🧪丨Twitch Sub T3": 1.3,
    };

    let rolePercentage = 1;
    let weekendPercentage = 1;

    for (const role of Array.from(member?.roles?.cache?.values() ?? [])) {
      if (rolesToCheck[role.name]) {
        rolePercentage *= rolesToCheck[role.name];
      }
    }

    const dayOfWeek = now.getDay();
    const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
    if (isWeekend) {
      weekendPercentage = 1.1;
    }

    // Une seule opération : compteur, date du dernier message et XP (si le délai de 10 s est écoulé).
    const resultat = await enregistrerMessage(User, {
      userID: message.author.id,
      username: message.author.username,
      serverID: message.guild.id,
      serverName: message.guild.name,
      maintenant: now,
      multiplicateur: rolePercentage * weekendPercentage,
    });

    // Le niveau se met à jour à partir de l'XP déjà écrite : l'XP n'est pas réécrite ici.
    if (resultat.utilisateur) {
      await levelUp(message, resultat.utilisateur, resultat.utilisateur.xp, { gainAtomique: true });
    }

    // Commandes personnalisées : réponse automatique si le message correspond à un déclencheur du serveur.
    // Sans commande configurée sur le serveur, rien n'est fait (voir utils/commandesPersonnalisees.js).
    await traiterCommandePersonnalisee(message).catch((erreur) => console.error("[COMMANDES PERSO] Réponse impossible :", erreur));

    // Gestion des suggestions (configuration lue depuis le cache, voir utils/configServeur.js)
    const serverConfig = await configServeur(message.guild.id);

    if (!serverConfig || !serverConfig.suggestionsChannelID) return;
    if (message.channel.id !== serverConfig.suggestionsChannelID) return;
    if (!message.content.trim()) return;

    const suggestionText = message.content.slice(0, 1024);

    const alreadySuggested = await Suggestion.findOne({
      suggestionText,
      serverID: message.guild.id,
    });

    if (alreadySuggested) {
      return message.reply({
        content: "💡丨𝐂ette suggestion a déjà été proposée, noob !",
      });
    }

    let suggEmbed = new EmbedBuilder()
      .setColor("DarkVividPink")
      .setTitle("丨𝐒uggestion")
      .setDescription(suggestionText)
      .setThumbnail(message.author.displayAvatarURL({ dynamic: true }))
      .addFields([
        {
          name: "𝐏roposé par :",
          value: message.author ? message.author.toString() : "Auteur inconnu",
          inline: true,
        },
        { name: "𝐏our", value: "0", inline: true },
        { name: "𝐂ontre", value: "0", inline: true },
      ]);

    const suggestionMessage = await bot.channels.cache
      .get(serverConfig.suggestionsChannelID)
      .send({ embeds: [suggEmbed] });

    // Enregistre la suggestion
    await Suggestion.create({
      messageID: suggestionMessage.id,
      userID: message.author.id,
      suggestionText,
      channelID: message.channel.id,
      serverID: message.guild.id,
      serverName: message.guild.name,
    });

    const buttonRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`SUGG_ACCEPTSUGG_${suggestionMessage.id}`)
        .setEmoji("✔️")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`SUGG_NOPSUGG_${suggestionMessage.id}`)
        .setEmoji("✖️")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`SUGG_CONFIGSUGG_${suggestionMessage.id}`)
        .setEmoji("⚙️")
        .setStyle(ButtonStyle.Secondary)
    );

    await suggestionMessage.edit({ embeds: [suggEmbed], components: [buttonRow] });
    await message.delete().catch(console.error);
  },
};
