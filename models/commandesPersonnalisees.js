const mongoose = require("mongoose");

// Réponses automatiques d'un serveur (utils/commandesPersonnalisees.js). Un déclencheur est unique par serveur ;
// il est stocké normalisé (minuscules, espaces réduits), ce qui évite les doublons « Bonjour » / « bonjour ».
const commandePersonnaliseeSchema = new mongoose.Schema({
  serverID: { type: String, required: true },
  declencheur: { type: String, required: true },
  typeDeclenchement: { type: String, enum: ["exact", "commence", "contient"], required: true },
  reponse: { type: String, required: true, maxlength: 500 },
  auteurID: { type: String, required: true },
  creeLe: { type: Date, default: Date.now },
}, { versionKey: false });

commandePersonnaliseeSchema.index({ serverID: 1, declencheur: 1 }, { unique: true });

module.exports = mongoose.model("CommandePersonnalisee", commandePersonnaliseeSchema, "Commandes personnalisees");
