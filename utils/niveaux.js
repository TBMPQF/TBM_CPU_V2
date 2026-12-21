// Niveau, prestige et XP totale, calculés à partir de l'XP. Source unique pour levelUp, le daily, le chifoumi, le rang et la boutique.
//
// Modèle : `xp` est la progression dans le prestige en cours, `level` le niveau, `prestige` le nombre de prestiges.
// L'XP totale (« carrière ») est l'XP du prestige en cours plus le bloc de chaque prestige déjà passé. Le bloc du prestige p
// est l'XP à atteindre pour passer le niveau 51, soit 51² × (100 + 15 p). Le niveau L du prestige p commence à L² × (100 + 15 p).
// Tous les seuils restent en nombres entiers : pas d'arrondi flottant sur les limites.

const LMAX = 50;
const BASE_PRESTIGE = 100;
const PAS_PRESTIGE = 15;

function entier(valeur) {
  const nombre = Math.floor(Number(valeur));
  return Number.isFinite(nombre) ? nombre : 0;
}

// (100 + 15 p) / 100 est le facteur du prestige p. On garde le numérateur, entier.
function echellePrestige(prestige) {
  return BASE_PRESTIGE + PAS_PRESTIGE * Math.max(0, entier(prestige));
}

// XP du prestige p à atteindre pour passer le niveau 51, donc le prestige suivant.
function blocPrestige(prestige) {
  return 51 * 51 * echellePrestige(prestige);
}

// Niveau atteint avec `xp` XP dans le prestige p : le plus grand L tel que L² × (100 + 15 p) ≤ xp.
// À partir du prestige 1 le niveau est au moins 1 : un prestige ne se garde pas au niveau 0.
// Renvoie 51 ou plus si l'XP dépasse le bloc : c'est à l'appelant de passer au prestige suivant.
function niveauDepuisXp(xp, prestige = 0) {
  const p = Math.max(0, entier(prestige));
  const echelle = echellePrestige(p);
  const x = Math.max(0, entier(xp));
  let niveau = Math.floor(Math.sqrt(x / echelle));
  while (niveau > 0 && niveau * niveau * echelle > x) niveau -= 1;
  while ((niveau + 1) * (niveau + 1) * echelle <= x) niveau += 1;
  return p > 0 ? Math.max(1, niveau) : niveau;
}

// État (prestige, niveau, XP du prestige) correspondant à une XP totale. Inverse de carriereDerivee.
function etatDepuisCarriere(carriere) {
  let reste = Math.max(0, entier(carriere));
  let prestige = 0;
  while (reste >= blocPrestige(prestige)) {
    reste -= blocPrestige(prestige);
    prestige += 1;
  }
  return { prestige, level: Math.min(niveauDepuisXp(reste, prestige), LMAX), xp: reste };
}

// XP totale d'un utilisateur : l'XP de son prestige en cours plus les blocs des prestiges passés. Elle ne lit pas le champ
// careerXP, qui peut être absent (anciens documents) ou en retard sur l'XP réelle.
function carriereDerivee(utilisateur) {
  const prestige = Math.max(0, entier(utilisateur?.prestige));
  let total = Math.max(0, entier(utilisateur?.xp));
  for (let i = 0; i < prestige; i += 1) total += blocPrestige(i);
  return total;
}

module.exports = { LMAX, blocPrestige, niveauDepuisXp, etatDepuisCarriere, carriereDerivee };
