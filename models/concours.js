"use strict";
// Concours : un message public avec un bouton « Participer ». Le tirage au sort a lieu à la fin (vérifiée toutes les 30 secondes).
const mongoose = require("mongoose");

const concoursSchema = new mongoose.Schema({
  messageId: { type: String, required: true, unique: true },
  channelId: { type: String, required: true },
  guildId: { type: String, required: true },
  auteurId: { type: String, required: true },
  titre: { type: String, required: true },
  lot: { type: String, required: true },
  roleRequisId: { type: String, default: null },
  nombreGagnants: { type: Number, default: 1 },
  finAt: { type: Date, required: true },
  participants: { type: [String], default: [] },
  termine: { type: Boolean, default: false },
  gagnants: { type: [String], default: [] },
  tirages: { type: Number, default: 0 },
});

concoursSchema.index({ termine: 1, finAt: 1 });

module.exports = mongoose.model("Concours", concoursSchema);
