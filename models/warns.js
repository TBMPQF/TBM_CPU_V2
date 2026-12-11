const mongoose = require('mongoose');

// Une entrée du casier : avertissement, sanction, retrait ou avertissement automatique.
// Sans ce schéma, Mongoose écarte l'historique à l'écriture (chemin inconnu).
const entreeSchema = new mongoose.Schema({
    type: { type: String, required: true },
    detail: { type: String, default: '' },
    raison: { type: String, default: '' },
    auteurId: { type: String, default: '' },
    auteurNom: { type: String, default: '' },
    date: { type: Date, default: Date.now },
}, { _id: false });

const warnSchema = new mongoose.Schema({
    userId: { type: String, required: true },
    guildId: { type: String, required: true },
    userName: { type: String, required: true },
    guildName: { type: String, required: true },
    warnings: { type: Number, default: 0 },
    muteEnd: { type: Date },
    historique: { type: [entreeSchema], default: [] },
});

module.exports = mongoose.model('Warning', warnSchema, 'Warns');
