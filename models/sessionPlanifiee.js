"use strict";
// Session planifiée (LFG) : une annonce avec une date, des inscriptions « Je viens » / « Peut-être » et un rappel 15 minutes avant.
const mongoose = require("mongoose");

const sessionPlanifieeSchema = new mongoose.Schema({
  messageId: { type: String, required: true, unique: true },
  channelId: { type: String, required: true },
  guildId: { type: String, required: true },
  organisateurId: { type: String, required: true },
  titre: { type: String, required: true },
  precisions: { type: String, default: "" },
  debut: { type: Date, required: true },
  // Nombre de places ; null = sans limite.
  places: { type: Number, default: null },
  // Identifiants des personnes inscrites. Une personne n'est jamais dans les deux listes à la fois.
  viens: { type: [String], default: [] },
  peutEtre: { type: [String], default: [] },
  rappelEnvoye: { type: Boolean, default: false },
  // Vrai quand la session est annulée ou close (3 heures après son début).
  termine: { type: Boolean, default: false },
  annulee: { type: Boolean, default: false },
});

sessionPlanifieeSchema.index({ termine: 1, debut: 1 });
sessionPlanifieeSchema.index({ guildId: 1, organisateurId: 1, termine: 1 });

module.exports = mongoose.model("SessionPlanifiee", sessionPlanifieeSchema);
