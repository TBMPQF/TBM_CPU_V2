// Bonus Falconix du Daily : activation et taux de drop, réglés dans /setconfig (section Daily).
// Valeurs par défaut, celles d'avant le réglage : bonus actif, 8 % de chance, entre 0,3 et 0,7 Falconix.
const TAUX_PAR_DEFAUT = 8; // en pourcentage
const GAIN_MIN = 0.3;
const GAIN_MAX = 0.7;

// Réglages lus dans la configuration du serveur. Un champ absent ou invalide prend sa valeur par défaut.
function lireReglagesDailyFalconix(configuration) {
  const brut = configuration?.dailyFalconixTaux;
  const taux = brut === null || brut === undefined ? NaN : Number(brut);
  return {
    actif: configuration?.dailyFalconixActif !== false,
    taux: Number.isFinite(taux) && taux >= 0 && taux <= 100 ? taux : TAUX_PAR_DEFAUT,
  };
}

// Tire le bonus d'un Daily. `hasard` remplace Math.random dans les tests. Sans bonus actif, aucun tirage n'est fait.
function tirerBonusFalconix({ actif, taux }, hasard = Math.random) {
  if (!actif || !(taux > 0)) return { gagne: false, montant: 0 };
  if (!(hasard() < taux / 100)) return { gagne: false, montant: 0 };
  const montant = Math.round((hasard() * (GAIN_MAX - GAIN_MIN) + GAIN_MIN) * 1000) / 1000;
  return { gagne: true, montant };
}

// Saisie du taux : « 8 », « 12,5 » ou « 12.5 » (deux décimales au plus), entre 0 et 100. Renvoie null si elle est invalide.
function lireTauxDaily(saisie) {
  const texte = String(saisie ?? "").trim();
  if (!/^\d{1,3}([.,]\d{1,2})?$/.test(texte)) return null;
  const taux = Number(texte.replace(",", "."));
  return taux <= 100 ? taux : null;
}

// Affichage : 8 → « 8 » ou « 8 % » ; 12.5 → « 12,5 » ou « 12,5 % ».
function ecrireTaux(taux) {
  return String(taux).replace(".", ",");
}
function formaterTaux(taux) {
  return `${ecrireTaux(taux)} %`;
}

module.exports = { TAUX_PAR_DEFAUT, GAIN_MIN, GAIN_MAX, lireReglagesDailyFalconix, tirerBonusFalconix, lireTauxDaily, ecrireTaux, formaterTaux };
