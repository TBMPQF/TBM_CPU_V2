// Commandes personnalisées : une réponse automatique quand un message du serveur correspond à un déclencheur.
// Inactif tant qu'aucune commande n'existe sur le serveur : un message ne déclenche alors ni requête ni réponse.
// Gérées par les commandes /commande-perso-ajouter, /commande-perso-supprimer et /commande-perso-liste (administrateurs).
const CommandePersonnalisee = require("../models/commandesPersonnalisees");

const TYPES = ["exact", "commence", "contient"];
const MAX_PAR_SERVEUR = 25;
const LONGUEUR_DECLENCHEUR = { min: 3, max: 100 };
const LONGUEUR_REPONSE_MAX = 500;
const DUREE_CACHE_MS = 5 * 60 * 1000;
const DELAI_UTILISATEUR_MS = 10 * 1000;
const DELAI_SALON_MS = 3 * 1000;
const MAX_DELAIS_CONSERVES = 5000;

// Mentions de masse : refusées dans un déclencheur comme dans une réponse.
const MENTION_DE_MASSE = /@(everyone|here)\b|<@&/i;

// Ordre de recherche : une commande exacte passe avant une commande qui commence ou contient le texte.
const RANG_TYPE = { exact: 0, commence: 1, contient: 2 };

const cache = new Map(); // serverID -> { commandes, expireLe }
const delais = new Map(); // clé -> instant de fin du délai anti-spam

// Forme comparable d'un texte : minuscules, espaces réduits.
function normaliser(texte) {
  return String(texte ?? "").normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
}

function tronquer(texte, maximum) {
  return texte.length > maximum ? `${texte.slice(0, maximum - 1)}…` : texte;
}

// Vérifie une saisie avant tout enregistrement. Renvoie les valeurs normalisées, ou la raison du refus.
function valider({ declencheur, reponse, typeDeclenchement }) {
  const declencheurNormalise = normaliser(declencheur);
  const type = normaliser(typeDeclenchement || "exact");
  const reponseNettoyee = String(reponse ?? "").trim();

  if (declencheurNormalise.length < LONGUEUR_DECLENCHEUR.min || declencheurNormalise.length > LONGUEUR_DECLENCHEUR.max) {
    return { ok: false, erreur: `le déclencheur doit faire entre ${LONGUEUR_DECLENCHEUR.min} et ${LONGUEUR_DECLENCHEUR.max} caractères.` };
  }
  if (MENTION_DE_MASSE.test(declencheurNormalise)) {
    return { ok: false, erreur: "le déclencheur ne peut pas contenir @everyone, @here ni une mention de rôle." };
  }
  if (!TYPES.includes(type)) {
    return { ok: false, erreur: "le type doit être exact, commence ou contient." };
  }
  if (reponseNettoyee.length === 0 || reponseNettoyee.length > LONGUEUR_REPONSE_MAX) {
    return { ok: false, erreur: `la réponse doit faire entre 1 et ${LONGUEUR_REPONSE_MAX} caractères.` };
  }
  if (MENTION_DE_MASSE.test(reponseNettoyee)) {
    return { ok: false, erreur: "la réponse ne peut pas contenir @everyone, @here ni une mention de rôle." };
  }
  return { ok: true, valeurs: { declencheur: declencheurNormalise, typeDeclenchement: type, reponse: reponseNettoyee } };
}

// Une commande correspond si le message, normalisé, respecte son type.
function correspond(commande, contenu) {
  if (commande.typeDeclenchement === "exact") return contenu === commande.declencheur;
  if (commande.typeDeclenchement === "commence") return contenu.startsWith(commande.declencheur);
  return contenu.includes(commande.declencheur);
}

// Première commande qui correspond, dans l'ordre donné (celui de commandesDuServeur).
function trouverCommande(commandes, contenu) {
  return commandes.find((commande) => correspond(commande, contenu)) ?? null;
}

// Commandes d'un serveur, lues depuis un cache de 5 minutes. Un ajout, une modification ou une suppression
// vide le cache du serveur (voir invaliderCommandes). Une erreur de base remonte et n'est pas mise en cache.
async function commandesDuServeur(serverID) {
  const maintenant = Date.now();
  const enCache = cache.get(serverID);
  if (enCache && enCache.expireLe > maintenant) return enCache.commandes;

  const lues = await CommandePersonnalisee.find({ serverID }).lean();
  const commandes = lues
    .map((ligne) => ({
      id: String(ligne._id),
      declencheur: ligne.declencheur,
      typeDeclenchement: ligne.typeDeclenchement,
      reponse: ligne.reponse,
      auteurID: ligne.auteurID,
      creeLe: new Date(ligne.creeLe ?? 0).getTime(),
    }))
    .sort((a, b) => (RANG_TYPE[a.typeDeclenchement] - RANG_TYPE[b.typeDeclenchement])
      || (a.creeLe - b.creeLe)
      || a.declencheur.localeCompare(b.declencheur));

  cache.set(serverID, { commandes, expireLe: maintenant + DUREE_CACHE_MS });
  return commandes;
}

function invaliderCommandes(serverID) {
  cache.delete(serverID);
}

// Ajoute une commande, ou remplace celle qui a le même déclencheur. Refuse au-delà de MAX_PAR_SERVEUR.
// Renvoie { ok, remplacee } ou { ok: false, erreur }.
async function ajouterCommande(serverID, saisie) {
  const verifiee = valider(saisie);
  if (!verifiee.ok) return { ok: false, erreur: verifiee.erreur };
  const { declencheur, typeDeclenchement, reponse } = verifiee.valeurs;

  const dejaPresente = Boolean(await CommandePersonnalisee.exists({ serverID, declencheur }));
  if (!dejaPresente) {
    const nombre = await CommandePersonnalisee.countDocuments({ serverID });
    if (nombre >= MAX_PAR_SERVEUR) {
      return { ok: false, erreur: `ce serveur a déjà ${MAX_PAR_SERVEUR} commandes personnalisées. Supprime-en une avant d'en ajouter une.` };
    }
  }

  try {
    await CommandePersonnalisee.updateOne(
      { serverID, declencheur },
      {
        $set: { typeDeclenchement, reponse, auteurID: saisie.auteurID },
        $setOnInsert: { creeLe: new Date() },
      },
      { upsert: true }
    );
  } finally {
    invaliderCommandes(serverID);
  }
  return { ok: true, remplacee: dejaPresente };
}

// Supprime la commande de ce déclencheur. Renvoie true si elle existait.
async function supprimerCommande(serverID, declencheur) {
  try {
    const resultat = await CommandePersonnalisee.deleteOne({ serverID, declencheur: normaliser(declencheur) });
    return resultat.deletedCount === 1;
  } finally {
    invaliderCommandes(serverID);
  }
}

// Liste fraîche (le cache est relu) : ce qui s'affiche doit correspondre à ce qui est en base.
async function listerCommandes(serverID) {
  invaliderCommandes(serverID);
  return commandesDuServeur(serverID);
}

// Une ligne de la liste, avec des textes raccourcis pour tenir dans un message Discord.
function resumeCommande(commande) {
  return `• ${tronquer(commande.declencheur, 60)} (${commande.typeDeclenchement}) → ${tronquer(commande.reponse, 50)}`;
}

// Anti-spam : true si le délai de cette clé est écoulé.
function delaiLibre(cle, maintenant = Date.now()) {
  const fin = delais.get(cle);
  return fin === undefined || fin <= maintenant;
}

function marquerDelai(cle, duree, maintenant = Date.now()) {
  if (delais.size >= MAX_DELAIS_CONSERVES) {
    for (const [ancienne, fin] of delais) {
      if (fin <= maintenant) delais.delete(ancienne);
    }
  }
  delais.set(cle, maintenant + duree);
}

// Traite un message et envoie la réponse si une commande correspond. Renvoie true si une réponse est partie.
// Les bots et les webhooks sont ignorés. Une même commande ne répond pas plus d'une fois par utilisateur toutes
// les 10 secondes, ni plus d'une fois par salon toutes les 3 secondes. Aucune mention n'est notifiée.
async function traiterCommandePersonnalisee(message, maintenant = Date.now()) {
  if (!message.guild || message.author?.bot || message.webhookId) return false;
  const contenu = normaliser(message.content);
  if (!contenu) return false;

  const commandes = await commandesDuServeur(message.guild.id);
  if (commandes.length === 0) return false;

  const commande = trouverCommande(commandes, contenu);
  if (!commande) return false;

  const cleUtilisateur = `u:${message.guild.id}:${commande.id}:${message.author.id}`;
  const cleSalon = `s:${message.guild.id}:${commande.id}:${message.channel.id}`;
  if (!delaiLibre(cleUtilisateur, maintenant) || !delaiLibre(cleSalon, maintenant)) return false;

  // Le délai est posé avant l'envoi : deux messages reçus en même temps ne déclenchent pas deux réponses.
  marquerDelai(cleUtilisateur, DELAI_UTILISATEUR_MS, maintenant);
  marquerDelai(cleSalon, DELAI_SALON_MS, maintenant);

  await message.channel.send({ content: commande.reponse, allowedMentions: { parse: [] } });
  return true;
}

module.exports = {
  TYPES,
  MAX_PAR_SERVEUR,
  DELAI_UTILISATEUR_MS,
  DELAI_SALON_MS,
  normaliser,
  valider,
  correspond,
  trouverCommande,
  commandesDuServeur,
  invaliderCommandes,
  ajouterCommande,
  supprimerCommande,
  listerCommandes,
  resumeCommande,
  delaiLibre,
  marquerDelai,
  traiterCommandePersonnalisee,
};
