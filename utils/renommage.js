// Renommage d'un salon : seulement si le nom change, et jamais deux fois en même temps.
// Discord limite les renommages (environ deux par dix minutes et par salon). Un minuteur qui renomme
// toutes les 60 s empilerait des requêtes qui attendent cette limite : un appel qui tombe pendant
// un renommage en cours est donc ignoré, et le minuteur réessaiera au passage suivant.
const enCours = new WeakSet();

/**
 * @returns {Promise<boolean>} true si le salon a été renommé
 */
async function renommerSiChange(salon, nouveauNom) {
  if (!salon || salon.name === nouveauNom || enCours.has(salon)) return false;
  enCours.add(salon);
  try {
    await salon.setName(nouveauNom);
    return true;
  } finally {
    enCours.delete(salon);
  }
}

module.exports = { renommerSiChange };
