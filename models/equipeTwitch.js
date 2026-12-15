const mongoose = require("mongoose");

// Abonnements d'un serveur à une équipe Twitch (utils/equipesTwitch.js). `membres` : logins de l'équipe, relus toutes les
// 30 minutes. `annonces` : pour chaque membre, l'heure de début du dernier direct annoncé. Gardé en base, donc après un
// redémarrage rien n'est annoncé deux fois.
const annonceSchema = new mongoose.Schema({
  login: { type: String, required: true },
  debut: { type: String, required: true },
}, { _id: false });

const equipeTwitchSchema = new mongoose.Schema({
  serverID: { type: String, required: true },
  equipe: { type: String, required: true },
  nomAffiche: { type: String, default: "" },
  salonID: { type: String, required: true },
  membres: { type: [String], default: [] },
  membresLe: { type: Date, default: null },
  initialisee: { type: Boolean, default: false },
  annonces: { type: [annonceSchema], default: [] },
  creeLe: { type: Date, default: Date.now },
}, { versionKey: false });

equipeTwitchSchema.index({ serverID: 1, equipe: 1 }, { unique: true });

module.exports = mongoose.model("EquipeTwitch", equipeTwitchSchema, "Equipes twitch");
