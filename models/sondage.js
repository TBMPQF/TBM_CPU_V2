"use strict";
// Sondage : une question avec 2 à 5 réponses en boutons. Un vote par personne, modifiable tant que le sondage est ouvert.
const mongoose = require("mongoose");

const sondageSchema = new mongoose.Schema({
  messageId: { type: String, required: true, unique: true },
  channelId: { type: String, required: true },
  guildId: { type: String, required: true },
  auteurId: { type: String, required: true },
  question: { type: String, required: true },
  options: { type: [String], required: true },
  finAt: { type: Date, required: true },
  // Identifiant de la personne -> indice de la réponse choisie.
  votes: { type: Map, of: Number, default: {} },
  termine: { type: Boolean, default: false },
});

sondageSchema.index({ termine: 1, finAt: 1 });

module.exports = mongoose.model("Sondage", sondageSchema);
