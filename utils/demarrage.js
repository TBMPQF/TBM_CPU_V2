// État du démarrage, lu par le health check (/health). Une republication des commandes qui échoue y reste notée
// jusqu'à la republication suivante qui réussit.
let commandes = { republiees: null, erreur: null };

function enregistrerCommandesRepubliees(nombre) {
  commandes = { republiees: nombre, erreur: null };
}

function enregistrerEchecCommandes(erreur) {
  commandes = { republiees: null, erreur: erreur?.message ?? String(erreur) };
}

function etatDemarrage() {
  return { commandes: { ...commandes } };
}

module.exports = { enregistrerCommandesRepubliees, enregistrerEchecCommandes, etatDemarrage };
