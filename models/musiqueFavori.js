const mongoose = require('mongoose');

// Musiques en favori (bouton ❤️) : un seul état par serveur, affiché à tout le monde sur le panneau.
// La commande « -playlist » relance toutes les musiques en favori du serveur.
const musiqueFavoriSchema = new mongoose.Schema({
  serverId: { type: String, required: true },
  // Clé de la musique (identifiant YouTube, voir songKeyOf) : une musique n'est en favori qu'une fois par serveur.
  songKey: { type: String, required: true },
  songId: String,
  title: String,
  url: String,
  duration: Number,
  thumbnail: String,
  uploader: String,
  // Date du ❤️ : sert à relancer les favoris dans l'ordre où ils ont été ajoutés.
  addedAt: { type: Date, default: Date.now },
}, { versionKey: false });

musiqueFavoriSchema.index({ serverId: 1, songKey: 1 }, { unique: true });
musiqueFavoriSchema.index({ serverId: 1, addedAt: 1 });

// Nouvelle collection : l'ancienne (« Musique Favoris », un favori par personne) n'est plus lue ni écrite.
module.exports = mongoose.model('MusiqueFavori', musiqueFavoriSchema, 'Musique Favoris Serveur');
