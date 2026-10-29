const Warning = require("../models/warns");
const { getMuteRole } = require("../automod");

const TICK_MS = 60 * 1000;

// Retire le mute d'un membre dont l'échéance est passée, même si le bot a redémarré entre-temps
async function unmuteExpired(bot, doc) {
  const guild = bot.guilds.cache.get(doc.guildId);
  if (guild) {
    const muteRole = getMuteRole(guild);
    const member = await guild.members.fetch(doc.userId).catch(() => null);

    if (member && muteRole) {
      await member.roles.remove(muteRole).catch(err => {
        console.error("[MUTE] Impossible de retirer le rôle Muted:", err?.message);
      });
    }
    if (muteRole) {
      const stillUsed = guild.members.cache.some(m => m.roles.cache.has(muteRole.id));
      if (!stillUsed) await muteRole.delete().catch(() => {});
    }
  }

  await Warning.deleteOne({ _id: doc._id });
}

async function processExpiredMutes(bot) {
  const expired = await Warning.find({ muteEnd: { $lte: new Date() } }).lean();
  for (const doc of expired) {
    try {
      await unmuteExpired(bot, doc);
    } catch (err) {
      console.error("[MUTE] Erreur fin de mute:", err);
    }
  }
}

function startMuteTicker(bot) {
  setTimeout(() => processExpiredMutes(bot).catch(console.error), 30 * 1000);
  setInterval(() => processExpiredMutes(bot).catch(console.error), TICK_MS);
}

module.exports = { startMuteTicker };
