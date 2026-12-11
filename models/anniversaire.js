"use strict";
// Anniversaire d'un membre sur un serveur : seuls le jour et le mois sont gardés, jamais l'année.
const mongoose = require("mongoose");

const anniversaireSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  userId: { type: String, required: true },
  jour: { type: Number, required: true, min: 1, max: 31 },
  mois: { type: Number, required: true, min: 1, max: 12 },
  // Date du dernier message publié (AAAA-MM-JJ, heure de Paris) : évite de fêter deux fois le même jour.
  derniereAnnonce: { type: String, default: null },
});

anniversaireSchema.index({ guildId: 1, userId: 1 }, { unique: true });
anniversaireSchema.index({ guildId: 1, mois: 1, jour: 1 });

module.exports = mongoose.model("Anniversaire", anniversaireSchema);
