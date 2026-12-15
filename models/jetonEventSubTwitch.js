const mongoose = require("mongoose");

// Jeton utilisateur Twitch pour EventSub WebSocket (utils/eventsubTwitch.js). Un seul document, « principal ». Seul le
// refresh_token est gardé : il change à chaque renouvellement, et le jeton d'accès se redemande au démarrage.
const jetonEventSubTwitchSchema = new mongoose.Schema({
  cle: { type: String, required: true },
  refreshToken: { type: String, required: true },
  misAJourLe: { type: Date, default: Date.now },
}, { versionKey: false });

jetonEventSubTwitchSchema.index({ cle: 1 }, { unique: true });

module.exports = mongoose.model("JetonEventSubTwitch", jetonEventSubTwitchSchema, "Jeton EventSub Twitch");
