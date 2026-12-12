// Diagnostic du bot, pour la commande /sante : lecture seule, rien n'est modifié.
// (utils/sante.js est le health check de /health : ce module-ci n'a rien à voir avec lui.)
// Les fonctions de mise en forme sont pures (testées dans tests/test-diagnostic.js) ; collecterSante lit l'état réel.
const { EmbedBuilder, PermissionFlagsBits } = require("discord.js");
const mongoose = require("mongoose");
const ServerConfig = require("../models/serverConfig");
const { NOM_FIL } = require("./journalBoutique");
const { lireDerniereErreur } = require("./erreurs");
const { etatSuiviMinecraft } = require("./minecraft");

const DELAI_PING_MS = 3000;
const ETATS_MONGO = { 0: "déconnectée", 1: "connectée", 2: "connexion en cours", 3: "déconnexion en cours" };
// Permissions dont le bot a besoin pour écrire le journal dans le salon des logs.
const PERMISSIONS_SALON_LOGS = [
  { nom: "voir le salon", flag: PermissionFlagsBits.ViewChannel },
  { nom: "envoyer des messages", flag: PermissionFlagsBits.SendMessages },
  { nom: "intégrer des liens", flag: PermissionFlagsBits.EmbedLinks },
];

// Noms des permissions requises que `permissions` (un PermissionsBitField de salon) ne donne pas.
// Sans permissions connues, toutes les permissions requises manquent.
function permissionsManquantes(permissions, requises = PERMISSIONS_SALON_LOGS) {
  if (!permissions) return requises.map((r) => r.nom);
  return requises.filter((r) => !permissions.has(r.flag)).map((r) => r.nom);
}

function etatMongo(readyState) {
  return ETATS_MONGO[readyState] ?? "inconnue";
}

// 93 000 s -> « 1 j 1 h » ; 3 725 s -> « 1 h 2 min » ; 42 s -> « 42 s ».
function formaterDuree(secondes) {
  const total = Math.max(0, Math.floor(Number(secondes) || 0));
  const jours = Math.floor(total / 86400);
  const heures = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (jours) return `${jours} j ${heures} h`;
  if (heures) return `${heures} h ${minutes} min`;
  if (minutes) return `${minutes} min`;
  return `${total} s`;
}

function texteMinecraft(etat) {
  if (!etat) return "suivi désactivé (domaine absent de config.json)";
  if (etat.enPause) return `en pause après ${etat.echecs} échecs consécutifs`;
  const statut = etat.dernierStatut;
  if (!statut) return "pas encore interrogé";
  if (statut.enLigne) return `en ligne (${statut.joueurs}/${statut.max} joueurs)`;
  return "hors ligne";
}

function texteSalon(salon) {
  if (salon.id === null) return "non configuré";
  if (!salon.salon) return "introuvable (supprimé ?)";
  return `#${salon.salon.name}`;
}

function texteSalonLogs(logs) {
  if (logs.id === null) return "non configuré";
  if (!logs.salon) return "introuvable (supprimé ?)";
  const manque = logs.manquantes.length
    ? `⚠️ Permissions manquantes : ${logs.manquantes.join(", ")}`
    : "✅ Permissions complètes";
  return `#${logs.salon.name}\n${manque}`;
}

function texteFil(fil) {
  const textes = {
    absent: "absent (créé au prochain achat)",
    actif: "présent, actif",
    archivé: "présent, archivé (désarchivé au prochain achat)",
    illisible: "⚠️ lecture impossible",
    "non vérifié": "non vérifié (pas de salon des logs)",
  };
  return textes[fil.etat] ?? fil.etat;
}

function texteErreur(entree) {
  if (!entree) return "Aucune depuis le dernier rapport (toutes les 5 h).";
  const texte = entree.texte.length > 300 ? `${entree.texte.slice(0, 300)}…` : entree.texte;
  return `<t:${Math.floor(entree.date / 1000)}:R>\n\`\`\`${texte}\`\`\``;
}

// Ce qui demande une attention, en une phrase. Une liste vide veut dire que tout est en ordre.
function listerAvertissements(d) {
  const avertissements = [];
  if (d.mongo.etat !== 1) avertissements.push("base de données déconnectée");
  if (!(d.wsPingMs >= 0)) avertissements.push("connexion Discord");
  if (d.logs.id !== null && !d.logs.salon) avertissements.push("salon des logs introuvable");
  if (d.logs.salon && d.logs.manquantes.length) avertissements.push("permissions du salon des logs");
  if (d.fil.etat === "illisible") avertissements.push("fil boutique illisible");
  if (d.minecraft?.enPause) avertissements.push("suivi Minecraft en pause");
  return avertissements;
}

function construireEmbedSante(d) {
  const avertissements = listerAvertissements(d);
  return new EmbedBuilder()
    .setColor(avertissements.length ? "#faa61a" : "#43b581")
    .setTitle("🩺 Santé du bot")
    .setDescription(avertissements.length ? `⚠️ À vérifier : ${avertissements.join(", ")}.` : "✅ Tout est opérationnel.")
    .addFields(
      {
        name: "🔌 Discord",
        value: `Latence : ${d.wsPingMs >= 0 ? `${d.wsPingMs} ms` : "indisponible"}\nDémarré depuis : ${formaterDuree(d.uptimeSecondes)}\nMémoire : ${d.memoireMo} Mo`,
      },
      {
        name: "🗄️ Base de données",
        value: `Connexion : ${etatMongo(d.mongo.etat)}\nPing : ${d.mongo.pingMs !== null ? `${d.mongo.pingMs} ms` : "indisponible"}`,
      },
      { name: "📜 Salon des logs", value: texteSalonLogs(d.logs) },
      { name: "🧵 Fil « boutique »", value: texteFil(d.fil) },
      { name: "📢 Salon des annonces", value: texteSalon(d.annonces) },
      { name: "⛏️ Minecraft", value: texteMinecraft(d.minecraft) },
      { name: "🧯 Dernière erreur", value: texteErreur(d.derniereErreur) },
    )
    .setFooter({ text: "Lecture seule : aucune donnée n'est modifiée." })
    .setTimestamp();
}

async function salonDuServeur(guild, id) {
  if (!id) return { id: null, salon: null };
  const salon = guild.channels.cache.get(id) ?? (await guild.channels.fetch(id).catch(() => null));
  return { id, salon };
}

// Permissions que le bot n'a pas dans le salon des logs ; sans salon ou sans membre bot, rien à lister.
function permissionsManquantesDuBot(salon, guild) {
  if (!salon) return [];
  const moi = guild.members.me;
  return permissionsManquantes(moi ? salon.permissionsFor(moi) : null);
}

// Le fil « boutique » est cherché comme le fait journalBoutique : actif ou archivé, par son nom.
async function etatFilBoutique(salon) {
  if (!salon?.threads) return { etat: "non vérifié" };
  try {
    const actifs = await salon.threads.fetchActive();
    const archives = await salon.threads.fetchArchived();
    const fils = [...(actifs?.threads?.values() ?? []), ...(archives?.threads?.values() ?? [])];
    const fil = fils.find((f) => f.name === NOM_FIL);
    if (!fil) return { etat: "absent" };
    return { etat: fil.archived ? "archivé" : "actif" };
  } catch {
    return { etat: "illisible" };
  }
}

async function pingMongo() {
  const etat = mongoose.connection.readyState;
  if (etat !== 1 || !mongoose.connection.db) return { etat, pingMs: null };
  const debut = Date.now();
  let minuterie;
  const delai = new Promise((_, rejet) => {
    minuterie = setTimeout(() => rejet(new Error("délai dépassé")), DELAI_PING_MS);
  });
  try {
    await Promise.race([mongoose.connection.db.admin().ping(), delai]);
    return { etat, pingMs: Date.now() - debut };
  } catch {
    return { etat, pingMs: null };
  } finally {
    clearTimeout(minuterie);
  }
}

// Lit l'état réel du bot pour ce serveur. Ne modifie rien.
async function collecterSante({ bot, guild }) {
  const config = await ServerConfig.findOne({ serverID: guild.id }).catch(() => null);
  const logs = await salonDuServeur(guild, config?.logChannelID);
  const annonces = await salonDuServeur(guild, config?.AnnoucementChannelID);
  return {
    wsPingMs: bot.ws.ping,
    uptimeSecondes: process.uptime(),
    memoireMo: Math.round(process.memoryUsage().rss / 1048576),
    mongo: await pingMongo(),
    logs: { ...logs, manquantes: permissionsManquantesDuBot(logs.salon, guild) },
    annonces,
    fil: await etatFilBoutique(logs.salon),
    minecraft: etatSuiviMinecraft(),
    derniereErreur: lireDerniereErreur(),
  };
}

module.exports = {
  PERMISSIONS_SALON_LOGS,
  permissionsManquantes,
  etatMongo,
  formaterDuree,
  texteMinecraft,
  texteFil,
  texteErreur,
  listerAvertissements,
  construireEmbedSante,
  collecterSante,
};
