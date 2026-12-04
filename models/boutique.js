const mongoose = require("mongoose");
const { TYPES_ARTICLE, TITRE_PAR_DEFAUT, LIMITES } = require("../utils/boutiqueCatalogue");

// Boutique d'un serveur : les articles se gèrent dans /setconfig, les membres achètent avec leurs Falconix depuis /rank.
// Sans document, le catalogue par défaut s'affiche sans rien enregistrer (voir utils/boutique.js).
const articleSchema = new mongoose.Schema(
  {
    articleID: { type: String, required: true },
    nom: { type: String, required: true, maxlength: LIMITES.nom },
    description: { type: String, default: "", maxlength: LIMITES.description },
    emoji: { type: String, default: "", maxlength: LIMITES.emoji },
    type: { type: String, enum: TYPES_ARTICLE, required: true },
    prix: { type: Number, required: true, min: 0.001 },
    valeur: { type: Number, default: 1 },
    dureeHeures: { type: Number, default: 0 },
    roleID: { type: String, default: null },
    actif: { type: Boolean, default: true },
  },
  { _id: false }
);

const boutiqueSchema = new mongoose.Schema(
  {
    serverID: { type: String, required: true, unique: true },
    titre: { type: String, default: TITRE_PAR_DEFAUT, maxlength: 100 },
    imageURL: { type: String, default: null, maxlength: LIMITES.imageURL },
    articles: { type: [articleSchema], default: [] },
  },
  { versionKey: false }
);

module.exports = mongoose.model("Boutique", boutiqueSchema, "Boutiques");
