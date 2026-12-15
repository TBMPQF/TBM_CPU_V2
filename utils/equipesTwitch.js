// Alertes d'équipes Twitch par serveur : quand un membre d'une équipe suivie passe en direct, le salon choisi est prévenu.
// Les membres sont relus au plus toutes les 30 minutes (API Teams). Le premier passage est silencieux. Chaque direct
// n'est annoncé qu'une fois : l'heure de début du dernier direct annoncé est gardée par membre, en base.
// Un membre déjà suivi comme streamer sur le même serveur n'est pas annoncé ici (le suivi des streamers l'annonce déjà).
// Aucun rôle n'est donné, aucun message n'est supprimé, aucune mention n'est notifiée.
const EquipeTwitch = require("../models/equipeTwitch");

const MAX_PAR_SERVEUR = 5;
const PERIODE_MEMBRES_MS = 30 * 60 * 1000;
const MAX_ANNONCES_PAR_PASSAGE = 5;

function tronquer(texte, maximum) {
  return texte.length > maximum ? `${texte.slice(0, maximum - 1)}…` : texte;
}

// Nom d'équipe Twitch, donné tel quel ou dans un lien twitch.tv/team/<nom>. Renvoie null si le nom est invalide.
function nomEquipe(saisie) {
  const texte = String(saisie ?? "").trim().toLowerCase();
  const depuisLien = texte.match(/twitch\.tv\/team\/([a-z0-9_]+)/);
  const candidat = depuisLien ? depuisLien[1] : texte;
  return /^[a-z0-9_]{2,50}$/.test(candidat) ? candidat : null;
}

// Réponse de l'API Teams (GET /helix/teams?name=) : le tableau data contient l'équipe, et son champ users (absent si
// l'équipe n'a aucun membre). Renvoie { statut: 'ok', nomAffiche, membres } ou { statut: 'introuvable' }.
function lireReponseEquipe(corps, nom) {
  const equipe = corps?.data?.[0];
  if (!equipe) return { statut: "introuvable" };
  return {
    statut: "ok",
    nomAffiche: String(equipe.team_display_name || equipe.team_name || nom),
    membres: (equipe.users ?? []).map((membre) => String(membre.user_login ?? "").toLowerCase()).filter(Boolean),
  };
}

// Annonces déjà faites, par membre : une entrée par login, avec l'heure de début du dernier direct annoncé.
function fusionnerAnnonces(existantes, nouveaux) {
  const parLogin = new Map(existantes.map((annonce) => [annonce.login, annonce.debut]));
  for (const direct of nouveaux) parLogin.set(direct.login, direct.debut);
  return [...parLogin].map(([login, debut]) => ({ login, debut }));
}

// Ce qu'un passage fait d'une équipe. `reponses` : login → flux Twitch (null = hors ligne) ; un login absent n'a pas
// eu de réponse. Premier passage : silencieux, et seulement quand chaque membre a répondu. Ensuite, un direct dont
// l'heure de début diffère de celle déjà annoncée est annoncé (au plus MAX_ANNONCES_PAR_PASSAGE par passage).
function decideEquipe(abonnement, reponses, exclus) {
  const membres = (abonnement.membres ?? []).filter((login) => !exclus.has(login));
  const existantes = abonnement.annonces ?? [];
  const enDirect = membres
    .filter((login) => reponses.get(login))
    .map((login) => ({ login, flux: reponses.get(login), debut: String(reponses.get(login).started_at ?? "") }));

  if (!abonnement.initialisee) {
    if (!membres.every((login) => reponses.has(login))) return { lot: [], miseAJour: null };
    return { lot: [], miseAJour: { initialisee: true, annonces: fusionnerAnnonces(existantes, enDirect) } };
  }
  const dejaAnnonces = new Map(existantes.map((annonce) => [annonce.login, annonce.debut]));
  const lot = enDirect
    .filter((direct) => dejaAnnonces.get(direct.login) !== direct.debut)
    .slice(0, MAX_ANNONCES_PAR_PASSAGE);
  return { lot, miseAJour: lot.length > 0 ? { annonces: fusionnerAnnonces(existantes, lot) } : null };
}

function cleAnnonce(serverID, direct) {
  return `${serverID}|${direct.login}|${direct.debut}`;
}

function texteAnnonceEquipe(direct, abonnement) {
  const nom = direct.flux.user_name || direct.login;
  const titre = tronquer(String(direct.flux.title ?? "").trim() || "Sans titre", 200);
  const jeu = direct.flux.game_name ? `\nJeu : ${tronquer(String(direct.flux.game_name), 100)}` : "";
  const equipe = tronquer(abonnement.nomAffiche || abonnement.equipe, 60);
  return `🟣 **${nom}** est en direct sur Twitch (équipe ${equipe}) : **${titre}**${jeu}\nhttps://twitch.tv/${direct.login}`;
}

async function envoyer(salon, contenu) {
  await salon.send({ content: contenu, allowedMentions: { parse: [] } });
}

// Relit les membres des équipes dont la liste date de plus de 30 minutes. Twitch muet : nouvel essai au passage suivant.
// Équipe introuvable : la liste est gardée et le contrôle est reporté de 30 minutes.
async function rafraichirMembresEquipes({ serverIDs, lire, maintenant = Date.now() }) {
  const abonnements = await EquipeTwitch.find({ serverID: { $in: serverIDs } }).lean();
  for (const abonnement of abonnements) {
    if (abonnement.membresLe && maintenant - new Date(abonnement.membresLe).getTime() < PERIODE_MEMBRES_MS) continue;
    const reponse = await lire(abonnement.equipe);
    if (reponse.statut === "indisponible") continue;
    if (reponse.statut === "introuvable") {
      await EquipeTwitch.updateOne({ _id: abonnement._id }, { $set: { membresLe: new Date(maintenant) } });
      continue;
    }
    await EquipeTwitch.updateOne({ _id: abonnement._id }, {
      $set: {
        nomAffiche: reponse.nomAffiche,
        membres: reponse.membres,
        membresLe: new Date(maintenant),
        annonces: (abonnement.annonces ?? []).filter((annonce) => reponse.membres.includes(annonce.login)),
      },
    });
  }
}

// Un passage : envoie les annonces dues, puis enregistre l'état. Un même direct n'est envoyé qu'une fois par passage et
// par serveur, même si deux équipes suivies le partagent.
async function passageEquipes({ bot, serverIDs, reponses, exclusParServeur = new Map() }) {
  const abonnements = await EquipeTwitch.find({ serverID: { $in: serverIDs } }).lean();
  const envoyesCePassage = new Set();
  for (const abonnement of abonnements) {
    const exclus = exclusParServeur.get(abonnement.serverID) ?? new Set();
    const { lot, miseAJour } = decideEquipe(abonnement, reponses, exclus);
    const aEnvoyer = lot.filter((direct) => !envoyesCePassage.has(cleAnnonce(abonnement.serverID, direct)));
    const salon = bot.channels.cache.get(abonnement.salonID);
    // Salon introuvable : rien n'est noté, le passage suivant réessaiera.
    if (aEnvoyer.length > 0 && !salon) continue;
    for (const direct of aEnvoyer) {
      envoyesCePassage.add(cleAnnonce(abonnement.serverID, direct));
      await envoyer(salon, texteAnnonceEquipe(direct, abonnement))
        .catch((erreur) => console.error("[TWITCH] Annonce d'équipe impossible :", erreur.message));
    }
    if (miseAJour) await EquipeTwitch.updateOne({ _id: abonnement._id }, { $set: miseAJour });
  }
}

// `lire` renvoie { statut, nomAffiche, membres } (voir lireEquipeTwitch dans twitch.js).
async function ajouterEquipe({ serverID, saisie, salonID, lire, maintenant = Date.now() }) {
  const equipe = nomEquipe(saisie);
  if (!equipe) {
    return { ok: false, erreur: "nom d'équipe invalide : donne le nom de l'équipe ou son lien twitch.tv/team/…" };
  }
  const dejaLa = Boolean(await EquipeTwitch.exists({ serverID, equipe }));
  if (!dejaLa && (await EquipeTwitch.countDocuments({ serverID })) >= MAX_PAR_SERVEUR) {
    return { ok: false, erreur: `ce serveur a déjà ${MAX_PAR_SERVEUR} équipes suivies. Retire-en une avant d'en ajouter.` };
  }
  const reponse = await lire(equipe);
  if (reponse.statut === "indisponible") {
    return { ok: false, erreur: "Twitch n'a pas répondu : réessaie dans quelques minutes." };
  }
  if (reponse.statut === "introuvable") {
    return { ok: false, erreur: "équipe introuvable sur Twitch (vérifie le nom)." };
  }
  await EquipeTwitch.updateOne(
    { serverID, equipe },
    {
      $set: { salonID, nomAffiche: reponse.nomAffiche, membres: reponse.membres, membresLe: new Date(maintenant) },
      $setOnInsert: { initialisee: false, annonces: [], creeLe: new Date(maintenant) },
    },
    { upsert: true }
  );
  return { ok: true, equipe, nomAffiche: reponse.nomAffiche, membres: reponse.membres.length, remplacee: dejaLa };
}

async function retirerEquipe({ serverID, saisie }) {
  const equipe = nomEquipe(saisie);
  if (!equipe) return false;
  const resultat = await EquipeTwitch.deleteOne({ serverID, equipe });
  return resultat.deletedCount === 1;
}

async function listerEquipes(serverID) {
  return EquipeTwitch.find({ serverID }).sort({ creeLe: 1 }).lean();
}

// Logins de tous les membres suivis, sans doublon : une seule série d'appels Twitch pour tous les serveurs.
async function loginsDesEquipes(serverIDs) {
  const abonnements = await EquipeTwitch.find({ serverID: { $in: serverIDs } }).lean();
  return [...new Set(abonnements.flatMap((abonnement) => abonnement.membres ?? []))];
}

module.exports = {
  MAX_PAR_SERVEUR,
  PERIODE_MEMBRES_MS,
  MAX_ANNONCES_PAR_PASSAGE,
  nomEquipe,
  lireReponseEquipe,
  decideEquipe,
  texteAnnonceEquipe,
  rafraichirMembresEquipes,
  passageEquipes,
  ajouterEquipe,
  retirerEquipe,
  listerEquipes,
  loginsDesEquipes,
};
