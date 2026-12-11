const { ouvrirFormulaireSession } = require("../../interactions/session");
const { signalerErreur } = require("../../utils/erreursInteraction");

module.exports = {
  name: "session",
  description: "丨𝐏lanifie une session : date, inscriptions et rappel 15 minutes avant.",
  dm: false,
  // Ouvert à tous : chacun planifie ses sessions (une à venir à la fois). Seul l'organisateur, ou un modérateur, l'annule.
  permission: "Aucune",

  async execute(interaction) {
    try {
      return await ouvrirFormulaireSession(interaction);
    } catch (erreur) {
      await signalerErreur(interaction, erreur, { contexte: "/session" });
    }
  },
};
