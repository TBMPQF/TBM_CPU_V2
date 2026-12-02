// Détecteurs purs, sans appel à Discord : spam de mentions @everyone / @here et vague d'arrivées (raid).

const SEUIL_MENTIONS_GLOBALES = 3;
const FENETRE_MENTIONS_MS = 30 * 1000;

const SEUIL_ARRIVEES_RAID = 6;
const FENETRE_ARRIVEES_MS = 15 * 1000;
const DUREE_RAID_MS = 5 * 60 * 1000;
const AGE_COMPTE_SUSPECT_MS = 7 * 24 * 60 * 60 * 1000;

// historique : Map identifiant du membre -> dates de ses dernières mentions globales.
// Renvoie true quand le seuil est atteint dans la fenêtre ; l'historique du membre est alors remis à zéro.
function mentionsGlobalesDeclenchees(historique, userId, maintenant = Date.now()) {
  const recentes = (historique.get(userId) ?? []).filter((date) => maintenant - date < FENETRE_MENTIONS_MS);
  recentes.push(maintenant);

  if (recentes.length >= SEUIL_MENTIONS_GLOBALES) {
    historique.delete(userId);
    return true;
  }
  historique.set(userId, recentes);
  return false;
}

const etatsRaid = new Map(); // serveurId -> { arrivees: [{ id, date, suspect }], bannis: Set, finRaid: number }

// Appelé à chaque arrivée. Renvoie les identifiants à bannir maintenant :
// pendant un raid, les comptes créés depuis moins de 7 jours, arrivés pendant la vague et pas encore bannis.
function identifiantsARannir(serveurId, { id, dateCreationCompte }, maintenant = Date.now()) {
  let etat = etatsRaid.get(serveurId);
  if (!etat) {
    etat = { arrivees: [], bannis: new Set(), finRaid: 0 };
    etatsRaid.set(serveurId, etat);
  }

  etat.arrivees = etat.arrivees.filter((arrivee) => maintenant - arrivee.date < FENETRE_ARRIVEES_MS);
  etat.arrivees.push({
    id,
    date: maintenant,
    suspect: maintenant - dateCreationCompte < AGE_COMPTE_SUSPECT_MS,
  });

  if (etat.arrivees.length >= SEUIL_ARRIVEES_RAID) {
    etat.finRaid = maintenant + DUREE_RAID_MS;
  }
  if (maintenant >= etat.finRaid) {
    etat.bannis.clear();
    return [];
  }

  const aBannir = etat.arrivees
    .filter((arrivee) => arrivee.suspect && !etat.bannis.has(arrivee.id))
    .map((arrivee) => arrivee.id);
  aBannir.forEach((id) => etat.bannis.add(id));
  return aBannir;
}

module.exports = {
  mentionsGlobalesDeclenchees,
  identifiantsARannir,
  SEUIL_MENTIONS_GLOBALES,
  FENETRE_MENTIONS_MS,
  SEUIL_ARRIVEES_RAID,
  FENETRE_ARRIVEES_MS,
  DUREE_RAID_MS,
  AGE_COMPTE_SUSPECT_MS,
};
