const mongoose = require('mongoose');

// Achat de la boutique : un rôle (définitif ou temporaire). expireLe reste vide pour un achat définitif.
const achatSchema = new mongoose.Schema({
  articleID: { type: String, required: true },
  achatLe: { type: Date, default: Date.now },
  expireLe: { type: Date, default: null },
  roleID: { type: String, default: null },
});

const userSchema = new mongoose.Schema({
  userID: { type: String, required: true },
  joinedAt: { type: Date, default: Date.now },
  username: { type: String, required: true },
  serverID: { type: String, required: true },
  serverName: { type: String, required: true },
  lastMessageDate: { type: Date, default: new Date() },
  xp: { type: Number, default : 0},
  level: { type: Number, default: 0 },
  messageCount: { type: Number, default: 0 },
  lastDaily: { type: Date, default: null },
  consecutiveDaily: { type: Number, default: 0 },
  lostConsecutiveDaily: { type: Number, default: 0 },
  maxDaily: {type: Number, default: 0},
  malusDaily : {type: Number, default: 0},
  malusDuration : {type: Number, default: 0},
  voiceTime: { type: Number, default: 0 },
  // Instant jusqu'auquel le temps vocal est compté, écrit avec chaque crédit : sert à reprendre après un redémarrage.
  vocalCreditedAt: { type: Date, default: null },
  prestige: { type: Number, default: 0 },
  falconix: { type: Number, default: 0},
  recidive: { type: Number, default: 0},
  careerXP: { type: Number, default: 0 },
  // Nombre de bumps Disboard : incrémenté à chaque bump (Events/messageCreate.js), affiché dans /rank.
  bumps: { type: Number, default: 0 },
  // Compteurs de la semaine, remis à zéro par le récapitulatif du dimanche (utils/recapHebdo.js)
  semaineMessages: { type: Number, default: 0 },
  semaineXP: { type: Number, default: 0 },
  semaineVocal: { type: Number, default: 0 },
  // Boutique
  achats: { type: [achatSchema], default: [] },
  boostXpJusqua: { type: Date, default: null },
  boostXpMultiplicateur: { type: Number, default: 1 },
  jetonsRattrapage: { type: Number, default: 0 },
}, { versionKey: false, strict: true });

userSchema.index({ userID: 1, serverID: 1 }, { unique: true });
// Le planificateur cherche les achats échus toutes les 10 minutes (utils/boutique.js).
userSchema.index({ 'achats.expireLe': 1 });
// Classement /rank : compter les membres devant un utilisateur sur son serveur (commands/levels/rank.js).
userSchema.index({ serverID: 1, prestige: -1, xp: -1 });

module.exports = mongoose.model('User', userSchema, 'Levels');
