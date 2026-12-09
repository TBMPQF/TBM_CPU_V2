const mongoose = require('mongoose');

const musicSchema = new mongoose.Schema({
  serverId: String,
  messageId: String,
  channelId: String,
  // Mode AutoDJ (bouton 🔁) : gardé en base pour survivre aux redémarrages.
  autoDj: { type: Boolean, default: false },
}, { versionKey: false});

module.exports = mongoose.model('Music', musicSchema);
