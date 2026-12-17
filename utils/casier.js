"use strict";
// Casier d'un membre : compteur d'avertissements et historique des sanctions, dans la collection Warns.
// Chaque écriture est une seule requête atomique : deux sanctions simultanées ne s'écrasent pas.
const Warning = require("../models/warns");

// L'historique reste borné : au-delà, les entrées les plus anciennes sont écartées.
const TAILLE_MAX_HISTORIQUE = 100;

// Ajoute une entrée au casier, en le créant au besoin. `compte` augmente le compteur d'avertissements.
async function enregistrerEntree({ userId, guildId, userName, guildName }, entree, { compte = 0 } = {}) {
  const modification = {
    $push: { historique: { $each: [{ ...entree, date: new Date() }], $slice: -TAILLE_MAX_HISTORIQUE } },
    $setOnInsert: { userName, guildName },
  };
  if (compte) modification.$inc = { warnings: compte };
  return Warning.findOneAndUpdate({ userId, guildId }, modification, {
    upsert: true,
    returnDocument: 'after',
    setDefaultsOnInsert: true,
  });
}

// Retire jusqu'à `nombre` avertissements, sans passer sous zéro. Renvoie null si le membre n'a jamais eu de casier.
async function retirerAvertissements({ userId, guildId }, nombre, auteur) {
  const casier = await Warning.findOne({ userId, guildId });
  if (!casier) return null;
  const avant = Math.max(casier.warnings, 0);
  const retires = Math.min(nombre, avant);
  if (retires === 0) return { avant, apres: avant, retires };
  const pluriel = retires > 1 ? "s" : "";
  await Warning.updateOne(
    { _id: casier._id },
    {
      $inc: { warnings: -retires },
      $push: {
        historique: {
          $each: [{
            type: "retrait",
            detail: `${retires} avertissement${pluriel} retiré${pluriel}`,
            raison: "",
            auteurId: auteur.id,
            auteurNom: auteur.nom,
            date: new Date(),
          }],
          $slice: -TAILLE_MAX_HISTORIQUE,
        },
      },
    }
  );
  return { avant, apres: avant - retires, retires };
}

// Lit le casier d'un membre (null s'il n'en a pas).
function lireCasier({ userId, guildId }) {
  return Warning.findOne({ userId, guildId });
}

module.exports = { enregistrerEntree, retirerAvertissements, lireCasier, TAILLE_MAX_HISTORIQUE };
