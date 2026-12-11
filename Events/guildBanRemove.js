// Journal d'audit : un débannissement est publié dans le salon des logs (voir utils/audit.js).
const { journaliserDebannissement } = require("../utils/audit");

module.exports = {
  name: "guildBanRemove",
  execute(ban, bot) {
    return journaliserDebannissement(ban, bot).catch((erreur) => console.error("[AUDIT] Débannissement :", erreur));
  },
};
