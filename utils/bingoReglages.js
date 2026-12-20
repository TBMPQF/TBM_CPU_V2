// Réglages du bingo par serveur (écran Bingo de /setconfig) et calculs qui en dépendent.
// Ce module ne touche ni à la base ni à Discord : il se teste seul (tests/test-bingo-reglages.js).

const ETAT_DB = {
  ACTIF: "𝐀𝐂𝐓𝐈𝐅",
  INACTIF: "𝐈𝐍𝐀𝐂𝐓𝐈𝐅",
};

// Les quatre indices, dans l'ordre où ils sont envoyés pendant la manche.
// `delai` est la position de l'indice sur cinq : une manche de 5 minutes envoie 1, 2, 3 et 4 minutes après le départ.
const INDICES = [
  { valeur: "parite", libelle: "Parité", description: "le nombre est pair ou impair", delai: 1 },
  { valeur: "moitie", libelle: "Moitié", description: "le nombre est dans la première ou la seconde moitié", delai: 2 },
  { valeur: "tranche", libelle: "Tranche", description: "le nombre est dans un intervalle d'un dixième de la plage", delai: 3 },
  { valeur: "proche", libelle: "Plus proche", description: "la meilleure proposition et son sens (si quelqu'un a proposé)", delai: 4 },
];

// Fréquence des manches : intervalle aléatoire, en jours, entre la fin d'une manche et la suivante.
const FREQUENCES = {
  "2a5": { min: 2, max: 5, court: "2 à 5 jours", phrase: "tous les 2 à 5 jours" },
  quotidienne: { min: 1, max: 1, court: "chaque jour", phrase: "chaque jour" },
  hebdo: { min: 7, max: 7, court: "chaque semaine", phrase: "chaque semaine" },
};

const DUREES = [3, 5, 10];
const PLAGES = [100, 500, 1000];
const XP_CHOIX = [0, 100, 250, 500, 1000];

// Valeurs proposées à chaque clic sur un bouton de réglage, dans l'ordre. La première est la valeur par défaut.
const CYCLES = {
  frequence: ["2a5", "quotidienne", "hebdo"],
  dureeMinutes: DUREES,
  plage: PLAGES,
  xpParticipation: XP_CHOIX,
};

const REGLAGES_PAR_DEFAUT = Object.freeze({
  indices: INDICES.map((indice) => indice.valeur),
  frequence: "2a5",
  dureeMinutes: 5,
  plage: 500,
  xpParticipation: 250,
  roleID: null,
});

// Silence : aucune manche ne démarre entre ces heures, heure de Paris, fin exclue.
const SILENCE = { debut: 0, fin: 7 };
const FORMAT_HEURE = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Europe/Paris" });

function heureParis(date) {
  return Number(FORMAT_HEURE.format(date));
}

function estSilence(date = new Date()) {
  const heure = heureParis(date);
  const { debut, fin } = SILENCE;
  return debut < fin ? heure >= debut && heure < fin : heure >= debut || heure < fin;
}

function dansListe(liste, valeur, parDefaut) {
  return liste.includes(valeur) ? valeur : parDefaut;
}

// Une liste vide reste vide (aucun indice). Une liste sans aucune valeur connue est abîmée : retour au défaut.
function lireIndices(valeurs) {
  // Un tableau Mongoose n'est pas toujours un vrai tableau : on le copie avant de le lire.
  if (valeurs == null || typeof valeurs[Symbol.iterator] !== "function") return REGLAGES_PAR_DEFAUT.indices.slice();
  const liste = Array.from(valeurs);
  if (liste.length === 0) return [];
  const connus = liste.filter((valeur) => INDICES.some((indice) => indice.valeur === valeur));
  return connus.length > 0 ? connus : REGLAGES_PAR_DEFAUT.indices.slice();
}

// Lit les réglages d'un document Bingo, lu avec ou sans lean. Une valeur absente ou invalide prend la valeur par défaut.
function lireReglages(doc) {
  return {
    indices: lireIndices(doc?.indices),
    frequence: dansListe(CYCLES.frequence, doc?.frequence, REGLAGES_PAR_DEFAUT.frequence),
    dureeMinutes: dansListe(DUREES, doc?.dureeMinutes, REGLAGES_PAR_DEFAUT.dureeMinutes),
    plage: dansListe(PLAGES, doc?.plage, REGLAGES_PAR_DEFAUT.plage),
    xpParticipation: dansListe(XP_CHOIX, doc?.xpParticipation, REGLAGES_PAR_DEFAUT.xpParticipation),
    roleID: typeof doc?.roleID === "string" && doc.roleID !== "" ? doc.roleID : null,
  };
}

// Valeur suivante du cycle d'un réglage. Au bout de la liste, on revient au début.
function valeurSuivante(cle, valeur) {
  const liste = CYCLES[cle];
  const position = liste.indexOf(valeur);
  return liste[(position + 1) % liste.length];
}

function intervalleFrequence(frequence) {
  const { min, max } = FREQUENCES[frequence] ?? FREQUENCES["2a5"];
  return { min, max };
}

// Indices d'une manche, dans l'ordre. `meilleure()` renvoie la meilleure proposition jusqu'ici ({ guess }) ou null.
// Les délais suivent la durée : sur 5 minutes, les indices tombent à 1, 2, 3 et 4 minutes.
// Le numéro affiché suit l'ordre réel : si « Parité » est décoché, le premier indice envoyé reste « Indice 1 ».
function construireIndices({ nombre, plage, dureeMs, indices, meilleure }) {
  const moitie = plage / 2;
  const taille = plage / 10;
  const textes = {
    parite: () => `le nombre mystère est **${nombre % 2 === 0 ? "pair" : "impair"}**.`,
    moitie: () => `le nombre mystère est ${nombre <= moitie ? `entre **1** et **${moitie}**` : `entre **${moitie + 1}** et **${plage}**`}.`,
    tranche: () => {
      const debut = Math.floor((nombre - 1) / taille) * taille + 1;
      return `le nombre mystère est entre **\`${debut}\`** et **\`${debut + taille - 1}\`**.`;
    },
    proche: () => {
      const proposition = meilleure();
      if (proposition?.guess == null) return null;
      const sens = proposition.guess < nombre ? "plus grand" : "plus petit";
      return `la meilleure proposition jusqu'ici était **\`${proposition.guess}\`** — le nombre mystère est **${sens}**.`;
    },
  };
  return INDICES.filter((indice) => indices.includes(indice.valeur)).map((indice, rang) => ({
    delay: Math.round((dureeMs * indice.delai) / 5),
    make: () => {
      const texte = textes[indice.valeur]();
      return texte ? `💡**丨**𝐈ndice ${rang + 1} : ${texte}` : null;
    },
  }));
}

// Durée lisible : « 45 s », « 2 min », « 1 min 12 s ».
function formaterDuree(secondes) {
  const total = Math.max(0, Math.round(Number(secondes) || 0));
  const minutes = Math.floor(total / 60);
  const reste = total % 60;
  if (minutes === 0) return `${reste} s`;
  return reste === 0 ? `${minutes} min` : `${minutes} min ${reste} s`;
}

module.exports = {
  ETAT_DB,
  INDICES,
  FREQUENCES,
  DUREES,
  PLAGES,
  XP_CHOIX,
  CYCLES,
  REGLAGES_PAR_DEFAUT,
  SILENCE,
  lireReglages,
  valeurSuivante,
  intervalleFrequence,
  construireIndices,
  estSilence,
  heureParis,
  formaterDuree,
};
