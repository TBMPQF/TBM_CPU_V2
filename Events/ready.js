const { journaliserErreur } = require("../utils/erreurs");
const { EmbedBuilder, ChannelType } = require("discord.js");
const { construireEmbedBase, ligneBaseLecture } = require("../utils/musique/embedBase");
const { migrerSalonMusique } = require("../utils/musique/salonMusique");
const Discord = require("discord.js");
const loadSlashCommands = require("../handlers/loaders/loadSlashCommands");
const { chargerCommandesPourServeur } = loadSlashCommands;
const config = require("../config.json");
const ServerConfig = require("../models/serverConfig");
const ServerRole = require("../models/serverRole");
const CommandesServeur = require("../models/commandesServeur");
const User = require("../models/experience");
const Music = require("../models/music")
const SearchMateMessage = require('../models/searchMate');
const userChannels = require('../models/userChannels');
const VocalChannel = require('../models/vocalGames');
const { SERVEUR_TBM_ID } = require('../utils/serveurs');
const { restaurerSuiviVocal, initializeXpDistributionInterval } = require('../models/shared');
const { verifierEtLancerJeuxBingo } = require('../bingoFunctions');
const fs = require('fs');
const { startTwitchCheck } = require('../twitch');
const { demarrerNotificationsVideo } = require("../utils/notificationsVideo");
const { networkInterfaces, hostname } = require("os");
const { startComplianceTicker } = require("../utils/complianceTicker");
const ApexStats = require("../models/apexStats");
const { demarrerTaches, publierRapportErreursMaintenant } = require("../utils/taches");
const { enregistrerCommandesRepubliees, enregistrerEchecCommandes, enregistrerServeurCommandes } = require("../utils/demarrage");
const { demarrerEcheances } = require("../utils/echeances");
const { demarrerActivite } = require("../utils/activite");
const { demarrerSuiviMinecraft } = require("../utils/minecraft");
const { demarrerRecapHebdo } = require("../utils/recapHebdo");
const { mettreAJourSalonEnLigne } = require("../utils/salonEnLigne");
const { demarrerFootball } = require("../utils/football");
const { COMMIT } = require("../utils/version");
const { publierMessageConnexion } = require("../utils/messageConnexion");

module.exports = {
  name: "clientReady",
  async execute(bot) {
    startComplianceTicker(bot);
    
    //Log de portainer en fichier .txt
    const CHANNEL_ID = '1272586896920285365';
    const logFilePath = 'logs/error.log';

    const now = new Date();
    const day = String(now.getDate()).padStart(2, '0');
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const year = now.getFullYear();
    const hours = String(now.getHours()).padStart(2, '0');
    const minute = String(now.getMinutes()).padStart(2, '0');
    const seconds = String(now.getSeconds()).padStart(2, '0');

    const timestamp = `${day}-${month}-${year}_${hours}h${minute}min${seconds}s`;
    const filteredLogFilePath = `Error_Scan_${timestamp}.js`;

    async function sendLogs() {
      try {
        if (fs.existsSync(logFilePath)) {
          const logContent = fs.readFileSync(logFilePath, 'utf-8');
          if (logContent.trim().length === 0) {
            return; 
          }
          fs.writeFileSync(filteredLogFilePath, logContent);

          const channel = await bot.channels.fetch(CHANNEL_ID);
          if (channel) {
            await channel.send({
              files: [filteredLogFilePath],
            });
          }

          fs.unlinkSync(filteredLogFilePath);
        } else {
          console.error(`Le fichier de logs n'a pas été trouvé à l'emplacement : ${logFilePath}`);
        }
      } catch (error) {
        console.error('Erreur lors de l\'envoi des logs:', error);
      }
    }

    await sendLogs();

    // Lancer le Bingo + la vérif Twitch
    verifierEtLancerJeuxBingo(bot);
    
    //Reprise du suivi vocal (temps et XP) des membres déjà en vocal, là où le bot s'était arrêté : voir models/shared.js
    for (const [, guild] of bot.guilds.cache) {
      await guild.members.fetch().catch(journaliserErreur("démarrage : chargement des membres"));
      await guild.channels.fetch().catch(journaliserErreur("démarrage : chargement des salons"));
    }
    // Une erreur ici ne doit pas bloquer le reste du démarrage (playlist, commandes, tâches).
    let ancrageVocal = null;
    try {
      ancrageVocal = await restaurerSuiviVocal(bot);
    } catch (erreur) {
      console.error("[VOCAL XP] Reprise du suivi vocal impossible :", erreur);
    }
    initializeXpDistributionInterval(bot, ancrageVocal);

    //Gestion qui supprime le vocal de jeu crée lorsqu'il tombe à 0 utilisateurs
    const ApexVoiceCategoryID = '716810236417278034';
    const CODVoiceCategoryID = '908478418939707493';
    bot.on('voiceStateUpdate', async (oldState) => {
      if (oldState.channel && oldState.channel.members.size === 0) {
        const voiceChannel = oldState.channel;
    
        if (voiceChannel.parentId === ApexVoiceCategoryID || voiceChannel.parentId === CODVoiceCategoryID) {
          const dbEntry = await VocalChannel.findOne({ channelId: voiceChannel.id });
    
          if (dbEntry) {
            try {
              await voiceChannel.delete('Channel is empty');
              await VocalChannel.deleteOne({ channelId: voiceChannel.id });
            } catch (error) {
              console.log('[GAME VOCAL] Erreur lors de la suppression du salon vocal :', error);
            }
          }
        }
      }
    });

    //Lecture de fermeture d'un salon vocal pour permettre d'en reouvrir un pour Apex
    bot.on('channelDelete', async channel => {
      if (ChannelType.GuildVoice) {
        for (let [userId, userChannel] of userChannels) {
          if (userChannel.id === channel.id) {
            userChannels.delete(userId);
            break;
          }
        }
    
        try {
          await VocalChannel.deleteOne({ channelId: channel.id });
        } catch (error) {
          console.error('[APEX VOCAL] Erreur lors de la suppression de la référence du canal dans la base de données:', error);
        }
      }
    });

    //Suppresion du message en BDD ainsi que de la recherche Apex Mate lors d'un démarrage en cas de crash ou simple redemarrage
    (async () => {
      try {
        const ongoingSearches = await SearchMateMessage.find({});
    
        for (const search of ongoingSearches) {
          const guild = bot.guilds.cache.get(search.guildId);
          if (guild) {
            const channel = guild.channels.cache.get(search.channelId);
            if (channel) {
              try {
                const messageToDelete = await channel.messages.fetch(search.messageId);
                if (messageToDelete) {
                  await messageToDelete.delete();
                } else {
                  console.warn('[APEX SEARCH] Message pas trouvé.');
                }
              } catch (err) {
                console.error('[APEX SEARCH] Erreur lors de la suppression du message:', err);
              }
              
              try {
                await SearchMateMessage.deleteOne({ _id: search._id });
              } catch (err) {
                console.error('[APEX SEARCH] Erreur lors de la suppression en BDD :', err);
              }
            }
          }
        }
      } catch (err) {
        console.error('[APEX SEARCH] Erreur lors de l\'event :', err);
      }
    })();

    // Réinitialise/crée le message de playlist pour la musique, dans le salon de musique du serveur (/setconfig, section Musique).
    async function resetMusicMessage(serverId, channelMusicId) {

      const channel = bot.channels.cache.get(channelMusicId) || await bot.channels.fetch(channelMusicId).catch(() => null);
      if (!channel) return console.error('Channel not found!');
      const guild = bot.guilds.cache.get(serverId) || await bot.guilds.fetch(serverId).catch(() => null);
      if (!guild) return console.error('Guild not found!');

      // Même embed de base que la musique (utils/musique/embedBase.js) : démarrage, mises à jour et arrêt.
      const newEmbed = construireEmbedBase(guild);
      const rowPlayOnly = ligneBaseLecture();

      const musicEntry = await Music.findOne({ serverId }).catch(() => null);
      if (musicEntry && musicEntry.messageId) {
        const dansCeSalon = !musicEntry.channelId || musicEntry.channelId === channel.id;
        const ancienSalon = dansCeSalon ? channel : await channel.guild.channels.fetch(musicEntry.channelId).catch(() => null);
        const existingMsg = ancienSalon ? await ancienSalon.messages.fetch(musicEntry.messageId).catch(() => null) : null;
        if (existingMsg && dansCeSalon) {
          await existingMsg.edit({ embeds: [newEmbed], components: [rowPlayOnly] }).catch(journaliserErreur("musique : mise à jour du panneau au démarrage"));
          return existingMsg;
        }
        // Panneau resté dans un ancien salon de musique : il est retiré, le nouveau part dans le salon configuré.
        if (existingMsg?.deletable) await existingMsg.delete().catch(journaliserErreur("musique : suppression de l'ancien panneau"));
      }

      const sent = await channel.send({ embeds: [newEmbed], components: [rowPlayOnly] }).catch(() => null);
      if (sent) {
        await Music.findOneAndUpdate(
          { serverId },
          { serverId, channelId: channel.id, messageId: sent.id },
          { upsert: true }
        ).catch(journaliserErreur("musique : enregistrement du panneau"));
      }
      return sent;
    }

    // Embed de musique : rafraîchi dans chaque serveur qui a un salon de musique configuré (/setconfig). Les serveurs déjà en service gardent leur salon (migration).
    await migrerSalonMusique(bot).catch(journaliserErreur("musique : migration du salon de musique"));
    const serveursMusique = await ServerConfig.find({ musiqueChannelID: { $nin: [null, ""] } }).lean().catch(() => []);
    for (const configMusique of serveursMusique) {
      await resetMusicMessage(configMusique.serverID, configMusique.musiqueChannelID).catch(journaliserErreur("musique : panneau au démarrage"));
    }
    loadSlashCommands(bot)
      .then((bilan) => enregistrerCommandesRepubliees(bilan))
      .catch((erreur) => {
        // Erreur globale (liste refusée, retrait des commandes globales impossible) : /health le signale, et le rapport d'erreurs part tout de suite.
        enregistrerEchecCommandes(erreur);
        console.error("[COMMANDES] Republication impossible au démarrage :", erreur);
        publierRapportErreursMaintenant(bot).catch(journaliserErreur("commandes : rapport d'erreurs immédiat"));
      });
    //Donne l'heure Française
    function formatTwoDigits(num) {
      return num < 10 ? `0${num}` : num.toString();
    }
    const date = new Date();
    const jour = formatTwoDigits(date.getDate());
    const mois = formatTwoDigits(date.getMonth() + 1);
    const annee = date.getFullYear();
    const heures = formatTwoDigits(date.getHours());
    const minutes = formatTwoDigits(date.getMinutes());
    const dateHeureFrancaise = `${jour}/${mois}/${annee} à ${heures}:${minutes}`;

    //Message connexion bot dans les logs
    console.log(
      "\x1b[33m" +
        `${bot.user.username} connecté le ` +
        "\x1b[33m" +
        `${dateHeureFrancaise}\n`
    );

    // Salon Minecraft : un seul minuteur, géré par utils/minecraft.js (au plus une interrogation toutes les 5 min).
    const TBMPQF_SERVER_ID = SERVEUR_TBM_ID;
    demarrerSuiviMinecraft({
      domaine: config.serveurMinecraftDOMAIN,
      obtenirServeur: () => bot.guilds.cache.get(TBMPQF_SERVER_ID),
    });
    // Récapitulatif du dimanche soir : un seul minuteur, et la semaine est réservée en base (utils/recapHebdo.js).
    demarrerRecapHebdo({ bot });
    //Interval pour mettre a jour le salon vocal membre connecté
    setInterval(async () => {
      const server = bot.guilds.cache.get(TBMPQF_SERVER_ID);
      mettreAJourSalonEnLigne(server);
    }, 60000);

    // Message lors de la suppression du bot d'un serveur
    bot.on("guildDelete", async (guild) => {
      enregistrerServeurCommandes(guild.id, null);
      try {
        await ServerRole.deleteMany({ serverID: guild.id });
        await ServerConfig.deleteMany({ serverID: guild.id });
        await User.deleteMany({ serverID: guild.id });
        await CommandesServeur.deleteMany({ serverID: guild.id });
      } catch (error) {
        console.error(
          "Erreur lors de la suppression de la configuration du serveur :",
          error
        );
      }
    });

    // Message lors d'un ajout du bot sur un nouveau serveur
    bot.on("guildCreate", async (guild) => {
      // Les commandes du nouveau serveur partent sans attendre le message d'accueil ni le DM au propriétaire.
      chargerCommandesPourServeur(bot, guild)
        .then(() => enregistrerServeurCommandes(guild.id, null))
        .catch((erreur) => {
          enregistrerServeurCommandes(guild.id, erreur);
          console.error(`[COMMANDES] Serveur « ${guild.name} » (${guild.id}) : publication impossible : ${erreur?.message ?? erreur}`);
        });
      try {
        const owner = await guild.fetchOwner();

        const serverConfig = new ServerConfig({
          serverID: guild.id,
          serverName: guild.name,
          roleChannelID: null,
          roleChannelName: null,
          logChannelID: null,
          logChannelName: null,
          reglementChannelID: null,
          reglementChannelName: null,
          dailyChannelID: null,
          dailyChannelName: null,
          welcomeChannelID: null,
          welcomeChannelName: null,
          roleWelcomeID: null,
          roleWelcomeName: null,
          implicationsChannelID: null,
          implicationsChannelName: null,
          suggestionsChannelID: null,
          suggestionsChannelName: null,
          ticketChannelID: null,
          ticketChannelName: null,
          roleReglementID: null,
          roleReglementName: null,
          ticketAdminRoleID: null,
          ticketAdminRoleName: null,
          TwitchChannelID : null,
          TwitchChannelName : null,
          TwitchRoleName : null,
          TwitchRoleID : null,
          AnnoucementChannelID : null,
          AnnoucementChannelName : null,
          lastBumpMessageID: null,
        });
        await serverConfig.save();

        const NewServerembed = new EmbedBuilder()
          .setTitle(`\`𝐇ey! 𝐔n grand 𝐌𝐄𝐑𝐂𝐈\` 🙏`)
          .setColor("#ffc394")
          .setDescription(
            `𝐏our commencer à utiliser toutes mes fonctionnalités, tu peux à présent me configurer en utilisant la commande \`/setConfig\` si tu es __administrateur__ du serveur (au minimum).\n\`𝐍'oublie pas de me mettre tout en haut de ta liste de rôle ainsi qu'administrateur du serveur.\`\n 𝐎u tout simplement rajouté le rôle __le plus haut__ de ton serveur au **bot**.\n\n𝐏our toute autre question, n'hésite surtout pas à contacter \`tbmpqf\` mon créateur.\n\n\n__𝐀vec moi, ta communauté à accès__ :\n\n◟𝐒ystème d'expérience complet. (message + vocal)\n◟𝐒ystème d'avertissement, mute.\n◟𝐍otifications des lives **𝐓witch**.\n◟𝐒ystème de ticket.\n◟𝐒ystème de suggestion.\n◟𝐁ingo avec des récompenses exclusive.\n◟𝐒ystème de menu déroulant pour les rôles.\n◟𝐄t bien plus !!`
          )
          .setThumbnail(guild.iconURL({ dynamic: true, size: 512 }))
          .setTimestamp()
          .setFooter({
            text: `𝐂ordialement, l'équipe de 𝐓𝐁𝐌_𝐂𝐏𝐔_𝐕𝟐`,
            iconURL: "https://i.postimg.cc/L8B87btv/faucon-fond.png",
          });
          try {
            const owner = await guild.fetchOwner();
            await owner.send({ embeds: [NewServerembed] });
          } catch (error) {
            if (error.code === 50007) {
              const textChannels = guild.channels.cache.filter(channel => channel.type === ChannelType.GuildText);
        
              const firstTextChannel = textChannels.first();
              if (firstTextChannel) {
                await firstTextChannel.send({ embeds: [NewServerembed] });
              }
            } else {
              console.error("Erreur lors de l'envoi du DM au propriétaire du serveur:", error);
            }
          }
        // Envoi sur mon discord pour m'informer d'un nouveau serveur
        const TBMPQFGuild = bot.guilds.cache.get(SERVEUR_TBM_ID)
        const TBMPQFChannelLog = TBMPQFGuild.channels.cache.get('838440585341566996');
        const NewServerInfo = new EmbedBuilder()
          .setAuthor({
            name: `${guild.name}`,
            iconURL: guild.iconURL({ dynamic: true, size: 512 }),
          })
          .setTitle(`\`-丨𝐍ouveau 𝐒erveur丨-\` 🙏`)
          .setColor("#ffc394")
          .setDescription(
            `𝐇eureux de t'annoncer que ton bot vient de rejoindre un nouveau serveur.\nCréateur : \`${owner.user.tag}\``
          )
          .setThumbnail(guild.iconURL({ dynamic: true, size: 512 }))
          .setTimestamp()
        TBMPQFChannelLog.send({ embeds: [NewServerInfo] });
      } catch (error) {
        console.error(
          "[DM OWNER] Erreur lors de l'envoi du message au propriétaire du serveur :",
          error
        );
      }
    });

    // Message de connexion du bot
    function getBotOrigin() {
      const nets = networkInterfaces();
      let isLocal = true;
      
      for (const name of Object.keys(nets)) {
        for (const net of nets[name]) {
          if (!net.internal && net.family === "IPv4") {
            isLocal = false;
            break;
          }
        }
        if (!isLocal) break;
      }

      const host = hostname();
      return isLocal ? `Local (${host})` : `Serveur (${host})`;
    }
    const myServerID = SERVEUR_TBM_ID;
    bot.guilds.cache.forEach((server) => {
      if (server.id === myServerID) {
        ServerConfig.findOne({ serverID: server.id })
          .then((serverConfig) => {
            if (serverConfig) {
              const logChannelID = serverConfig.logChannelID;
              const logChannel = bot.channels.cache.get(logChannelID);

              if (logChannel && logChannel instanceof Discord.TextChannel) {
                // Le message de connexion est édité à chaque démarrage, jamais reposté (le salon ne se remplit pas).
                publierMessageConnexion({
                  salon: logChannel,
                  serverID: server.id,
                  botId: bot.user.id,
                  configuration: serverConfig,
                  origine: getBotOrigin(),
                  commit: COMMIT,
                }).catch(journaliserErreur("démarrage : message de connexion"));
              }
            }
          })
          .catch((error) => {
            console.error(
              "Erreur lors de la récupération du salon de journalisation depuis la base de données :",
              error
            );
          });
      }
    });

    // Tâches automatiques : rappel Daily, le saviez-vous, rapport d'erreurs, tickets vides et tickets inactifs.
    demarrerTaches(bot);
    // Fin des concours : vérifiée toutes les 30 secondes.
    demarrerEcheances(bot);

    // Activité du bot : rotation normale, remplacée par le score du PSG pendant ses matchs.
    demarrerActivite(bot);
    demarrerFootball(bot, config.football_data_token);

    // Même emoji lors d'un emoji react
    bot.on('messageReactionAdd', async (reaction, user) => {
      if (user.bot) return;
      try {
        if (!reaction.message.partial) {
          await reaction.message.fetch();
        }
        if (!reaction.partial) {
          await reaction.fetch();
        }
        await reaction.message.react(reaction.emoji);
      } catch (error) {
        console.error('Erreur lors de la réaction automatique :', error);
      }
    });
    startTwitchCheck(bot);
    // Notifications de vidéos YouTube et de directs Kick (Kick reste désactivé sans jeton d'accès dans config.json)
    demarrerNotificationsVideo(bot, { jetonKick: config.kick?.accessToken ?? null });
  },
};

// Check sécurité pour les resets Apex Legends
async function safetyCheckApexResets() {
  const now = new Date();

  // Aujourd'hui à 04h
  const today4h = new Date(now);
  today4h.setHours(4, 0, 0, 0);
  if (now < today4h) today4h.setDate(today4h.getDate() - 1);

  // Lundi à 04h
  const monday4h = new Date(today4h);
  const day = monday4h.getDay(); // 0 = dimanche
  const diff = (day === 0 ? -6 : 1) - day;
  monday4h.setDate(monday4h.getDate() + diff);
  monday4h.setHours(4, 0, 0, 0);

  const users = await ApexStats.find({});

  let dailyFixed = 0;
  let weeklyFixed = 0;

  for (const user of users) {
    let changed = false;

    if (!user.dailyResetAt || user.dailyResetAt < today4h) {
      user.dailyRpGained = 0;
      user.dailyResetAt = today4h;
      changed = true;
      dailyFixed++;
    }

    if (!user.weeklyResetAt || user.weeklyResetAt < monday4h) {
      user.weeklyRpGained = 0;
      user.weeklyResetAt = monday4h;
      changed = true;
      weeklyFixed++;
    }

    if (changed) await user.save();
  }

  if (dailyFixed || weeklyFixed) {
    console.log(`[APEX] Remise à zéro : ${dailyFixed} quotidienne(s), ${weeklyFixed} hebdomadaire(s)`);
  }
}
safetyCheckApexResets();
