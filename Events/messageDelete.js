// Journal d'audit : un message supprimé est publié dans le salon des logs (voir utils/audit.js).
const { journaliserSuppression } = require("../utils/audit");

module.exports = {
  name: "messageDelete",
  execute(message) {
    return journaliserSuppression(message).catch((erreur) => console.error("[AUDIT] Suppression de message :", erreur));
  },
};
