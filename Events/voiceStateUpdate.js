// Événements vocaux : la règle de suivi (temps et XP) est dans models/shared.js, fonction traiterVocal.
const { traiterVocal } = require("../models/shared");

module.exports = {
  name: "voiceStateUpdate",
  async execute(oldState, newState) {
    try {
      const member = newState.member || oldState.member;
      if (!member || member.user?.bot) return;

      const guild = newState.guild ?? oldState.guild;
      if (!guild) return;

      // Ancien salon : celui de l'état précédent, ou à défaut celui du cache si l'objet manque.
      const oldChan = oldState.channel ?? (oldState.channelId ? guild.channels.cache.get(oldState.channelId) ?? null : null);
      await traiterVocal(guild, member, oldChan, newState.channel ?? null);
    } catch (err) {
      console.error("[VOCAL XP] Erreur voiceStateUpdate:", err);
    }
  },
};
