const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  userId:   { type: String, index: true, required: true },
  guildId:  { type: String, index: true, required: true },
  channelId:{ type: String, required: true },
  messageId:{ type: String, required: true },
  createdAt:{ type: Date, default: Date.now },
}, { versionKey: false });

// Un seul index sur createdAt. Avec index: true sur le champ en plus, MongoDB garde l'index simple et le TTL n'est jamais créé.
schema.index({ createdAt: 1 }, { expireAfterSeconds: 35 * 60 });

module.exports = mongoose.model('SearchMateMessage', schema, 'Recherche Mate');