const mongoose = require('mongoose');

// Une manche terminée, gardée pour l'écran de /setconfig (les cinq dernières seulement).
const mancheSchema = new mongoose.Schema({
  date: { type: Date, default: null },
  gagnantID: { type: String, default: null },
  numero: { type: Number, default: null },
  tempsSecondes: { type: Number, default: null },
  participants: { type: Number, default: 0 },
}, { _id: false });

const bingoSchema = new mongoose.Schema({
  serverID: { type: String, required: true },
  serverName: { type: String, required: true },
  lastBingoTime: { type: Date, default: null },
  nextBingoTime: { type: Date, default: null },
  etat: {
    type: String,
    enum: ['𝐀𝐂𝐓𝐈𝐅', '𝐈𝐍𝐀𝐂𝐓𝐈𝐅'],
    default: '𝐈𝐍𝐀𝐂𝐓𝐈𝐅'
  },
  bingoChannelName: { type: String, default: null },
  // Réglages de l'écran Bingo de /setconfig. Les valeurs par défaut reproduisent le bingo d'avant les réglages.
  indices: { type: [String], default: ['parite', 'moitie', 'tranche', 'proche'] },
  frequence: { type: String, default: '2a5' },
  dureeMinutes: { type: Number, default: 5 },
  plage: { type: Number, default: 500 },
  xpParticipation: { type: Number, default: 250 },
  roleID: { type: String, default: null },
  historique: { type: [mancheSchema], default: [] },
}, { versionKey: false });

const Bingo = mongoose.model('Bingo', bingoSchema, 'Bingos');

module.exports = Bingo;
