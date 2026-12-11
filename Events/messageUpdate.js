// Journal d'audit : un message modifié est publié dans le salon des logs, avec son ancien et son nouveau texte (voir utils/audit.js).
const { journaliserModification } = require("../utils/audit");

module.exports = {
  name: "messageUpdate",
  execute(ancien, nouveau) {
    return journaliserModification(ancien, nouveau).catch((erreur) => console.error("[AUDIT] Modification de message :", erreur));
  },
};
