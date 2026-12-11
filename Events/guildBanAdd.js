// Journal d'audit : un bannissement est publié dans le salon des logs, avec son auteur et sa raison (voir utils/audit.js).
const { journaliserBannissement } = require("../utils/audit");

module.exports = {
  name: "guildBanAdd",
  execute(ban, bot) {
    return journaliserBannissement(ban, bot).catch((erreur) => console.error("[AUDIT] Bannissement :", erreur));
  },
};
