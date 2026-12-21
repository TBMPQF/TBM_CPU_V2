const { journaliserErreur } = require("./utils/erreurs");
const { EmbedBuilder, ChannelType } = require("discord.js");
const Bingo = require("./models/bingo");
const ServerConfig = require("./models/serverConfig");
const User = require('./models/experience');
const levelUp = require('./models/levelUp');
const messagesRandom = require("./models/messageRandom");
const { falconixActifServeur } = require("./utils/falconixServeur");
const { ETAT_DB, lireReglages, intervalleFrequence, construireIndices, estSilence } = require("./utils/bingoReglages");
let isFirstSchedulerSweep = true;

const getAvatar = (user) => user?.displayAvatarURL?.({ size: 128, extension: 'png' }) ?? null;
const MINUTES_MODE = false;

function intervalleAleatoire(min, max) {
  if (MINUTES_MODE) {
    const minMs = min * 60 * 1000;
    const maxMs = max * 60 * 1000;
    return Math.floor(Math.random() * (maxMs - minMs + 1) + minMs);
  } else {
    const minMs = min * 24 * 60 * 60 * 1000;
    const maxMs = max * 24 * 60 * 60 * 1000;
    return Math.floor(Math.random() * (maxMs - minMs + 1) + minMs);
  }
}
// XP ajoutée en une seule écriture ($inc) : un gain de message ou de vocal reçu en même temps n'est pas écrasé.
// Renvoie true dès que l'XP est créditée (même si la mise à niveau qui suit échoue), false sinon.
async function ajouterXPUtilisateur(userId, guildId, xpAjouter, bot) {
  let user;
  try {
    user = await User.findOneAndUpdate({ userID: userId, serverID: guildId }, { $inc: { xp: xpAjouter, careerXP: xpAjouter } }, { returnDocument: 'after' });
  } catch (error) {
    console.error("[XP BINGO] Erreur lors de l'ajout des XP :", error);
    return false;
  }
  if (!user) return false;

  try {
    const guild = bot.guilds.cache.get(guildId);
    const member = guild ? await guild.members.fetch(userId).catch(() => null) : null;
    if (member) await levelUp({ guild, member, author: member.user }, user, user.xp, { gainAtomique: true });
  } catch (error) {
    console.error("[XP BINGO] Erreur lors de la mise à niveau :", error);
  }
  return true;
}
// Falconix ajoutés en une seule écriture ($inc) : un achat de boutique fait en même temps n'est pas écrasé.
async function ajouterFalconixUtilisateur(userId, guildId, elapsedSeconds = 0, totalAttempts = 0) {
  try {
    let base = 0.0005 + Math.random() * 0.001;
    let speedBonus = Math.max(1, 2.5 - (elapsedSeconds / 90));
    let attemptMalus = Math.max(0.6, 1.3 - totalAttempts / 70);
    let finalFalconix = base * speedBonus * attemptMalus;
    finalFalconix = Math.max(0.0004, Math.min(finalFalconix, 0.0035));

    finalFalconix = parseFloat(finalFalconix.toFixed(5));

    const user = await User.findOneAndUpdate(
      { userID: userId, serverID: guildId },
      { $inc: { falconix: finalFalconix } },
      { returnDocument: 'after' }
    );
    return user ? finalFalconix : null;
  } catch (error) {
    console.error("Erreur lors de l'ajout des Falconix :", error);
    return null;
  }
}
async function resolveBingoChannel(bot, guildId) {
  const guild = bot.guilds.cache.get(guildId);
  if (!guild) return null;

  const cfg = await ServerConfig.findOne({ serverID: guildId });
  const byId = cfg?.bingoChannelID;
  const bingoDoc = await Bingo.findOne({ serverID: guildId });
  const byName = bingoDoc?.bingoChannelName;

  let channel = null;

  if (byId) {
    channel = guild.channels.cache.get(byId) || await guild.channels.fetch(byId).catch(() => null);
    if (!channel) {
      await ServerConfig.updateOne({ serverID: guildId }, { $unset: { bingoChannelID: "" } });
      console.warn(`[BINGO] ID de salon invalide, purge: ${byId} @ ${guildId}`);
    }
  }

  if (!channel && byName) {
    channel = guild.channels.cache.find(c => c.name === byName) || null;
    if (!channel) {
      const all = await guild.channels.fetch().catch(() => null);
      if (all) channel = [...all.values()].find(c => c.name === byName) || null;
    }
    if (channel) {
      await ServerConfig.updateOne(
        { serverID: guildId },
        { $set: { bingoChannelID: channel.id, bingoChannelName: channel.name } },
        { upsert: true }
      );
      await Bingo.updateOne(
        { serverID: guildId },
        { $set: { bingoChannelName: channel.name } },
        { upsert: true }
      );
    }
  }

  if (channel && channel.type !== ChannelType.GuildText) {
    console.warn(`[BINGO] Le salon résolu n’est pas textuel: ${channel.id} (${channel.type})`);
  }

  return channel;
}
// Prochaine manche : un tirage dans l'intervalle réglé, hors des heures de silence.
// Avec une fréquence fixe (chaque jour, chaque semaine), le tirage donne toujours la même heure : on tire à nouveau
// un nombre limité de fois, puis on avance d'une heure à la fois jusqu'à sortir du silence (sept heures au plus).
function generateNextAllowedBingo(minDays = 2, maxDays = 5) {
  let next = new Date(Date.now() + intervalleAleatoire(minDays, maxDays));
  for (let essais = 0; essais < 100 && estSilence(next); essais += 1) {
    next = new Date(Date.now() + intervalleAleatoire(minDays, maxDays));
  }
  for (let decalages = 0; decalages < 24 && estSilence(next); decalages += 1) {
    next = new Date(next.getTime() + 60 * 60 * 1000);
  }
  return next;
}

const activeGuildRuns = new Set();

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Vrai pendant une manche, et pendant sa préparation : pas de deuxième manche en même temps sur un serveur.
function mancheEnCours(guildId) {
  return activeGuildRuns.has(guildId);
}

async function fetchAllBingoMessages(channel, maxMessages = 5000) {
  let lastId = null;
  const all = [];

  while (all.length < maxMessages) {
    const fetchLimit = Math.min(100, maxMessages - all.length);

    const fetched = await channel.messages.fetch({
      limit: fetchLimit,
      ...(lastId ? { before: lastId } : {})
    }).catch(() => null);

    if (!fetched || fetched.size === 0) break;

    const filtered = fetched.filter(m =>
      m.author.bot && m.embeds.length > 0 && (
        m.embeds[0].title?.startsWith('🎉◟𝐁ingo 𝐓ime!') ||
        m.embeds[0].title?.startsWith('⏳◟𝐁ingo 𝐓erminé') ||
        m.embeds[0].author?.name?.includes('◟𝐁ingo 𝐆agné')
      )
    );

    all.push(...filtered.values());

    lastId = fetched.last().id;
    if (!lastId) break;
  }

  return all;
}

// Supprime les messages des manches précédentes, pour ne laisser que la manche en cours.
async function supprimerAnciensMessages(channel) {
  try {
    const bingoMessages = await fetchAllBingoMessages(channel, 5000);
    for (const msg of bingoMessages) {
      await msg.delete().catch(journaliserErreur("bingo : suppression des anciens messages"));
      await sleep(100);
    }
  } catch (e) {
    console.warn(`[BINGO] Impossible de supprimer les anciens messages de bingo :`, e.message);
  }
}

async function lancerJeuBingo(guildId, bot) {
  if (!guildId) return;

  if (activeGuildRuns.has(guildId)) {
    console.log(`[BINGO] Manche déjà en cours pour ${guildId}, skip.`);
    return;
  }
  // Réservé tout de suite : le nettoyage des anciens messages peut durer, et une autre manche ne doit pas partir entre-temps.
  activeGuildRuns.add(guildId);
  let mancheLancee = false;

  try {
    const channel = await resolveBingoChannel(bot, guildId);
    if (!channel) {
      console.warn(`[BINGO] Aucun salon configuré. Manche annulée pour ${guildId}.`);
      return;
    }
    await supprimerAnciensMessages(channel);

    const bingoDoc = await Bingo.findOne({ serverID: guildId });
    const reglages = lireReglages(bingoDoc);
    const guild = bot.guilds.cache.get(guildId);
    const role = reglages.roleID ? guild?.roles?.cache?.get(reglages.roleID) : null;
    const nombre = Math.floor(Math.random() * reglages.plage) + 1;
    const dureeMs = reglages.dureeMinutes * 60 * 1000;
    const startTime = Date.now();
    let bingoWinner = null;
    let tempsGagnant = null;

    const bingoEmbed = new EmbedBuilder()
      .setColor('#0099ff')
      .setTitle('🎉◟𝐁ingo 𝐓ime!')
      .setDescription(`:8ball:丨𝐓rouve le nombre mystère entre **1** et **${reglages.plage}** dans les prochaines \`${reglages.dureeMinutes} minutes\` pour gagner !`)
      .setTimestamp();

    await channel.setRateLimitPerUser(10).catch(journaliserErreur("bingo : délai entre messages"));
    // Message de départ : supprimé à la fin, pour ne laisser que le message de fin.
    const messageDepart = await channel.send({
      ...(role ? { content: `<@&${role.id}>`, allowedMentions: { roles: [role.id] } } : {}),
      embeds: [bingoEmbed],
    });

    const numericMsgIds = new Set();
    let winnerMessageId = null;
    // Indice affiché : chaque nouvel indice remplace le précédent.
    let indiceAffiche = null;
    let termine = false;

    const participants = new Map();
    let closestGuess = null;
    let closestGuessUser = null;
    let closestGuessDifference = Infinity;

    const collector = channel.createMessageCollector({ time: dureeMs });
    mancheLancee = true;

    const hintTimers = [];
    const hints = construireIndices({
      nombre,
      plage: reglages.plage,
      dureeMs,
      indices: reglages.indices,
      meilleure: () => (closestGuessUser ? { guess: closestGuess } : null),
    });

    for (const hint of hints) {
      const timer = setTimeout(async () => {
        if (bingoWinner || termine) return;
        const texte = hint.make();
        if (!texte) return;
        const hintEmbed = new EmbedBuilder()
          .setColor('#f5c243')
          .setDescription(texte);
        const sent = await channel.send({ embeds: [hintEmbed] }).catch(() => null);
        if (!sent) return;
        // La manche s'est terminée pendant l'envoi : l'indice repart tout de suite.
        if (termine) return sent.delete().catch(journaliserErreur("bingo : indice après la fin de manche"));
        // Un nouvel indice remplace le précédent, qui est supprimé.
        const precedent = indiceAffiche;
        indiceAffiche = sent;
        if (precedent) await precedent.delete().catch(journaliserErreur("bingo : suppression de l'indice précédent"));
      }, hint.delay);
      hintTimers.push(timer);
    }

    collector.on('collect', async (message) => {
      if (message.author.bot) return;

      const content = message.content.trim();
      const isJustNumber = /^\d+$/.test(content);

      if (!participants.has(message.author.id)) {
        participants.set(message.author.id, { userId: message.author.id });
      }

      if (!isJustNumber) return;
      const guess = parseInt(content, 10);
      if (!Number.isFinite(guess)) return;
      numericMsgIds.add(message.id);

      if (guess < 1 || guess > reglages.plage) return;

      const diff = Math.abs(guess - nombre);

      if (guess === nombre) {
        bingoWinner = message.author;
        winnerMessageId = message.id;
        numericMsgIds.delete(message.id);

        const elapsedSeconds = (Date.now() - startTime) / 1000;
        tempsGagnant = Math.round(elapsedSeconds);
        // Falconix coupés sur ce serveur (/setconfig) : le gagnant reçoit une phrase sans récompense.
        const falconixActif = await falconixActifServeur(message.guild.id);
        const falconix = falconixActif
          ? await ajouterFalconixUtilisateur(bingoWinner.id, message.guild.id, elapsedSeconds, numericMsgIds.size)
          : null;
        const phrases = falconixActif ? messagesRandom.bingoGagnant : messagesRandom.bingoGagnantSansFalconix;
        let line = phrases[Math.floor(Math.random() * phrases.length)].replace(/<NUMERO>/g, String(nombre));
        // « X Falconix » sans le point : certaines phrases le font suivre d'autre chose que « ! ».
        if (falconixActif) line = line.replace('X Falconix', `**\`${falconix ?? 0}\` Falconix**`);

        const winEmbed = new EmbedBuilder()
          .setColor('#43b581')
          .setAuthor({ name: `${bingoWinner.tag} ◟𝐁ingo 𝐆agné !`, iconURL: getAvatar(bingoWinner) })
          .setDescription(line);

        await channel.send({ embeds: [winEmbed] }).catch(journaliserErreur("bingo : message de victoire"));
        collector.stop('found');
      } else {

        if (diff < closestGuessDifference) {
          closestGuess = guess;
          closestGuessUser = message.author;
          closestGuessDifference = diff;
        }
      }
    });

    collector.on('end', async () => {
      termine = true;
      hintTimers.forEach(t => clearTimeout(t));
      try {
        if (!bingoWinner) {
          const line = messagesRandom.bingoPerdant[Math.floor(Math.random() * messagesRandom.bingoPerdant.length)].replace(/<NUMERO>/g, String(nombre));
          const loseEmbed = new EmbedBuilder()
            .setColor('#f04747')
            .setTitle('⏳◟𝐁ingo 𝐓erminé')
            .setDescription(line);

          if (closestGuessUser) {
            loseEmbed.addFields({
              name: '𝐋e plus proche',
              value: `${closestGuessUser} avec **\`${closestGuess}\`**.`,
              inline: false,
            });
            const closestAvatar = getAvatar(closestGuessUser);
            if (closestAvatar) loseEmbed.setThumbnail(closestAvatar);
            loseEmbed.setFooter({ text: `𝐃ommage ${closestGuessUser.tag}...` });
          }

          await channel.send({ embeds: [loseEmbed] }).catch(journaliserErreur("bingo : message de défaite"));
        }

        await channel.setRateLimitPerUser(0).catch(journaliserErreur("bingo : remise à zéro du délai"));

        // Il ne doit rester que le message de fin : le départ et le dernier indice partent tout de suite.
        await messageDepart.delete().catch(journaliserErreur("bingo : suppression du message de départ"));
        if (indiceAffiche) await indiceAffiche.delete().catch(journaliserErreur("bingo : suppression de l'indice"));

        // XP de participation : tout membre qui a écrit pendant la manche. Réglée à 0, elle n'est pas versée.
        if (reglages.xpParticipation > 0) {
          for (const p of participants.values()) {
            await ajouterXPUtilisateur(p.userId, guildId, reglages.xpParticipation, bot).catch(journaliserErreur("bingo : XP de victoire"));
          }
        }

        // Toutes les propositions partent, y compris celle du gagnant.
        const propositions = [...numericMsgIds];
        if (winnerMessageId) propositions.push(winnerMessageId);
        for (const id of propositions) {
          const m = await channel.messages.fetch(id).catch(() => null);
          if (m) await m.delete().catch(journaliserErreur("bingo : suppression d'une proposition"));
          await sleep(120);
        }

        // Trace de la manche, pour l'écran de /setconfig : seules les cinq dernières sont gardées.
        const partie = {
          date: new Date(),
          gagnantID: bingoWinner?.id ?? null,
          numero: nombre,
          tempsSecondes: bingoWinner ? tempsGagnant : null,
          participants: participants.size,
        };
        const current = await Bingo.findOne({ serverID: guildId });
        const actif = Boolean(current && (current.etat || '').trim() === ETAT_DB.ACTIF);
        const { min, max } = intervalleFrequence(lireReglages(current).frequence);
        await Bingo.updateOne(
          { serverID: guildId },
          {
            $set: { lastBingoTime: new Date(), nextBingoTime: actif ? generateNextAllowedBingo(min, max) : null },
            $push: { historique: { $each: [partie], $slice: -5 } },
          },
          { upsert: true }
        );
      } catch (e) {
        console.error('[BINGO] Erreur fin de bingo :', e);
      } finally {
        activeGuildRuns.delete(guildId);
      }
    });
  } catch (e) {
    console.error('[BINGO] Erreur au lancement :', e);
  } finally {
    if (!mancheLancee) activeGuildRuns.delete(guildId);
  }
}


let isCheckingBingoGames = false;

async function verifierEtLancerJeuxBingo(bot) {
  if (isCheckingBingoGames) return;
  isCheckingBingoGames = true;

  try {
    const activeBingos = await Bingo.find({ etat: { $in: [ETAT_DB.ACTIF, 'ACTIF'] } });

    const now = Date.now();
    for (const b of activeBingos) {
      const next = b.nextBingoTime ? new Date(b.nextBingoTime).getTime() : 0;
      const due = !next || next <= now;

      const cfg = await ServerConfig.findOne({ serverID: b.serverID });
      if (!cfg?.bingoChannelID && !b.bingoChannelName) continue;

      if (due) {
        const { min, max } = intervalleFrequence(lireReglages(b).frequence);
        if (isFirstSchedulerSweep) {
          const nextTs = generateNextAllowedBingo(min, max);
          await Bingo.updateOne(
            { serverID: b.serverID },
            { $set: { nextBingoTime: nextTs } },
            { upsert: true }
          );
          continue;
        }

        const nextTs = generateNextAllowedBingo(min, max);
        await Bingo.updateOne(
          { serverID: b.serverID },
          { $set: { nextBingoTime: nextTs } },
          { upsert: true }
        );

        lancerJeuBingo(b.serverID, bot).catch(err => {
          console.error(`[BINGO] Échec lancement (server ${b.serverID}) :`, err);
        });
      }
    }
  } catch (error) {
    console.error("[BINGO] Erreur scheduler :", error);
  } finally {
    isCheckingBingoGames = false;
    if (isFirstSchedulerSweep) {
      isFirstSchedulerSweep = false;
    }
    setTimeout(() => verifierEtLancerJeuxBingo(bot), 20000);
  }
}

module.exports = {
  verifierEtLancerJeuxBingo,
  lancerJeuBingo,
  mancheEnCours,
  generateNextAllowedBingo,
  intervalleAleatoire,
  ajouterXPUtilisateur,
  ajouterFalconixUtilisateur,
  ETAT_DB,
};
