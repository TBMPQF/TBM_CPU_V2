const mongoose = require('mongoose');

// Musiques mises en favori avec le bouton ❤️ : propres à chaque personne et à chaque serveur.
// La commande « -playlist » les relance.
const musiqueFavoriSchema = new mongoose.Schema({
  serverId: { type: String, required: true },
  userId: { type: String, required: true },
  // Clé de la musique (identifiant YouTube, voir songKeyOf) : une musique n'est gardée qu'une fois par personne et par serveur.
  songKey: { type: String, required: true },
  songId: String,
  title: String,
  url: String,
  duration: Number,
  thumbnail: String,
  uploader: String,
  // Date du ❤️ : sert à relancer les favoris dans l'ordre où ils ont été aimés.
  addedAt: { type: Date, default: Date.now },
}, { versionKey: false });

musiqueFavoriSchema.index({ serverId: 1, userId: 1, songKey: 1 }, { unique: true });
musiqueFavoriSchema.index({ serverId: 1, userId: 1, addedAt: 1 });

module.exports = mongoose.model('MusiqueFavori', musiqueFavoriSchema, 'Musique Favoris');
