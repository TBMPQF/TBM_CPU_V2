"use strict";
// Journal d'audit : suppressions et modifications de messages, bannissements et débannissements partent dans le salon des logs.
// Les fichiers de Events/ ne font que transmettre l'événement ici.
const { AuditLogEvent } = require("discord.js");
const { enGras } = require("./typographie");
const { embedModeration, envoyerJournal, tronquer } = require("./journal");

const LIMITE_CONTENU = 1000;
const LIMITE_AVANT_APRES = 500;
// Le journal d'audit de Discord doit être récent pour être attribué à cette action.
const DELAI_AUDIT_MS = 10000;

// Qui a fait l'action sur ce membre, d'après le journal d'audit de Discord. Null si le journal n'est pas lisible ou ne correspond pas.
async function executeurRecent(serveur, type, cibleId) {
  try {
    const entree = (await serveur.fetchAuditLogs({ type, limit: 1 })).entries.first();
    if (!entree || entree.target?.id !== cibleId) return null;
    if (Date.now() - entree.createdTimestamp > DELAI_AUDIT_MS) return null;
    return entree.executor ?? null;
  } catch {
    return null;
  }
}

// Une suppression faite par l'automod est déjà au casier, avec le texte fautif : le journal d'audit ne la republie pas.
// La marque est consommée par cette suppression. Elle expire d'elle-même si Discord n'envoie pas l'événement.
const DELAI_MARQUE_AUTOMOD_MS = 60000;
const suppressionsAutomod = new Set();
function marquerSuppressionAutomod(idMessage) {
  suppressionsAutomod.add(idMessage);
  setTimeout(() => suppressionsAutomod.delete(idMessage), DELAI_MARQUE_AUTOMOD_MS).unref();
}
function annulerMarqueSuppressionAutomod(idMessage) {
  suppressionsAutomod.delete(idMessage);
}
function consommerMarqueAutomod(idMessage) {
  return suppressionsAutomod.delete(idMessage);
}

// Un message supprimé : son auteur, son salon, son texte et ses pièces jointes. Les messages des bots ne sont pas journalisés.
async function journaliserSuppression(message) {
  if (consommerMarqueAutomod(message.id)) return false;
  if (!message.guild || !message.author || message.author.bot) return false;
  const pieces = [...(message.attachments?.values() ?? [])];
  const texte = message.content?.trim() ?? "";
  if (!texte && pieces.length === 0) return false;

  const champs = [
    { name: "Salon", value: `<#${message.channelId}>`, inline: true },
    { name: "Auteur", value: `<@${message.author.id}>`, inline: true },
    { name: "Contenu", value: texte ? tronquer(texte, LIMITE_CONTENU) : "Pas de texte." },
  ];
  if (pieces.length) {
    champs.push({ name: "Pièces jointes", value: pieces.map((piece) => piece.name).join(", ") });
  }
  return envoyerJournal(message.guild, embedModeration({
    titre: `🗑️丨${enGras("Message supprimé")}`,
    auteur: message.author,
    couleur: "Grey",
    champs,
  }));
}

// Un message modifié : l'ancien et le nouveau texte. Un contenu inconnu (message non mis en cache) ou inchangé (aperçu de lien) n'est pas journalisé.
async function journaliserModification(ancien, nouveau) {
  if (!nouveau.guild || !nouveau.author || nouveau.author.bot) return false;
  if (typeof ancien.content !== "string" || ancien.content === nouveau.content) return false;

  return envoyerJournal(nouveau.guild, embedModeration({
    titre: `✏️丨${enGras("Message modifié")}`,
    auteur: nouveau.author,
    couleur: "Yellow",
    champs: [
      { name: "Salon", value: `<#${nouveau.channelId}>`, inline: true },
      { name: "Auteur", value: `<@${nouveau.author.id}>`, inline: true },
      { name: "Avant", value: ancien.content.trim() ? tronquer(ancien.content, LIMITE_AVANT_APRES) : "Pas de texte." },
      { name: "Après", value: nouveau.content?.trim() ? tronquer(nouveau.content, LIMITE_AVANT_APRES) : "Pas de texte." },
      { name: "Message", value: `[Ouvrir le message](${nouveau.url})` },
    ],
  }));
}

// Un bannissement fait hors du bot. Ceux du bot (/sanction) sont déjà journalisés avec leur raison : pas de doublon.
async function journaliserBannissement(ban, bot) {
  const executeur = await executeurRecent(ban.guild, AuditLogEvent.MemberBanAdd, ban.user.id);
  if (executeur?.id === bot.user.id) return false;
  const raison = ban.reason ?? (await ban.guild.bans.fetch(ban.user.id).then((b) => b.reason).catch(() => null));

  return envoyerJournal(ban.guild, embedModeration({
    titre: `🔨丨${enGras("Bannissement")}`,
    auteur: executeur ?? ban.user,
    couleur: "Red",
    champs: [
      { name: "Membre", value: `${ban.user.tag} · <@${ban.user.id}>`, inline: true },
      { name: "Modérateur", value: executeur ? `<@${executeur.id}>` : "Inconnu", inline: true },
      { name: "Raison", value: raison ?? "Aucune raison donnée." },
    ],
  }));
}

async function journaliserDebannissement(ban, bot) {
  const executeur = await executeurRecent(ban.guild, AuditLogEvent.MemberBanRemove, ban.user.id);
  if (executeur?.id === bot.user.id) return false;

  return envoyerJournal(ban.guild, embedModeration({
    titre: `✅丨${enGras("Débannissement")}`,
    auteur: executeur ?? ban.user,
    couleur: "Green",
    champs: [
      { name: "Membre", value: `${ban.user.tag} · <@${ban.user.id}>`, inline: true },
      { name: "Modérateur", value: executeur ? `<@${executeur.id}>` : "Inconnu", inline: true },
    ],
  }));
}

module.exports = {
  journaliserSuppression,
  journaliserModification,
  journaliserBannissement,
  journaliserDebannissement,
  marquerSuppressionAutomod,
  annulerMarqueSuppressionAutomod,
};
