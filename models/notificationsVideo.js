const mongoose = require("mongoose");

// Abonnements aux nouvelles vidéos YouTube et aux directs Kick d'un serveur (utils/notificationsVideo.js).
// Un abonnement est unique par serveur, plateforme et identifiant. L'état (vidéos déjà vues, direct déjà annoncé)
// est gardé ici : après un redémarrage, rien n'est annoncé deux fois.
const notificationVideoSchema = new mongoose.Schema({
  serverID: { type: String, required: true },
  plateforme: { type: String, enum: ["youtube", "kick"], required: true },
  identifiant: { type: String, required: true },
  salonID: { type: String, required: true },
  initialisee: { type: Boolean, default: false },
  dejaVus: { type: [String], default: [] },
  enDirect: { type: Boolean, default: false },
  debutAnnonce: { type: String, default: null },
  creeLe: { type: Date, default: Date.now },
}, { versionKey: false });

notificationVideoSchema.index({ serverID: 1, plateforme: 1, identifiant: 1 }, { unique: true });

module.exports = mongoose.model("NotificationVideo", notificationVideoSchema, "Notifications video");
