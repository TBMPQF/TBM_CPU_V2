const mongoose = require('mongoose');

// Empreinte de la liste de commandes publiée sur chaque serveur : tant qu'elle ne change pas, rien n'est republié
// au redémarrage (handlers/loaders/loadSlashCommands.js). Une entrée est supprimée avec le serveur.
const commandesServeurSchema = new mongoose.Schema({
  serverID: { type: String, required: true, unique: true },
  empreinte: { type: String, required: true },
  publieeLe: { type: Date, default: Date.now },
}, { versionKey: false });

module.exports = mongoose.model('CommandesServeur', commandesServeurSchema, 'Commandes serveur');
