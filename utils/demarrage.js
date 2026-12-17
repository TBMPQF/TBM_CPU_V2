// État du démarrage, lu par le health check (/health).
// - Une erreur globale (commandes refusées, retrait des commandes globales impossible) est notée jusqu'à la
//   publication suivante qui réussit : /health passe alors au rouge.
// - Un serveur où la publication échoue n'est pas une panne du bot : il est compté ici et journalisé, sans faire
//   passer /health au rouge. Le nom du serveur n'est pas exposé par /health.
let commandes = { erreur: null, nombreCommandes: null, misesAJour: 0, inchangees: 0 };
const serveursSansCommandes = new Map(); // serveurID -> message d'erreur

function enregistrerCommandesRepubliees(bilan) {
  commandes = {
    erreur: null,
    nombreCommandes: bilan.nombreCommandes,
    misesAJour: bilan.misesAJour,
    inchangees: bilan.inchangees,
  };
  serveursSansCommandes.clear();
  for (const echec of bilan.echecs) serveursSansCommandes.set(echec.serveurID, echec.erreur);
}

function enregistrerEchecCommandes(erreur) {
  commandes = { ...commandes, erreur: erreur?.message ?? String(erreur) };
}

// Un serveur : erreur = null quand ses commandes sont à jour (publiées ou déjà présentes).
function enregistrerServeurCommandes(serveurID, erreur = null) {
  if (erreur) serveursSansCommandes.set(serveurID, erreur?.message ?? String(erreur));
  else serveursSansCommandes.delete(serveurID);
}

function etatDemarrage() {
  return {
    commandes: { ...commandes, serveursSansCommandes: serveursSansCommandes.size },
  };
}

module.exports = { enregistrerCommandesRepubliees, enregistrerEchecCommandes, enregistrerServeurCommandes, etatDemarrage };
