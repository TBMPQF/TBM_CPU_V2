"use strict";
// Sessions planifiées (LFG) : lecture des places, embed, boutons, liste des inscrits, rappel 15 minutes avant
// et clôture 3 heures après le début. Les réponses des membres sont traitées dans interactions/session.js.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require("discord.js");
const SessionPlanifiee = require("../models/sessionPlanifiee");
const { enGras } = require("./typographie");

const COULEUR = "#b3c7ff";
const PLACES_MIN = 2;
const PLACES_MAX = 99;
const PREFIXE_REPONSE = "SESSION_REPONSE_";
const ID_ANNULER = "SESSION_ANNULER";
const RAPPEL_AVANT_MS = 15 * 60 * 1000;
const CLOTURE_APRES_DEBUT_MS = 3 * 60 * 60 * 1000;
const LIMITE_PASSAGE = 20;
const TENTATIVES_RAPPEL_MAX = 3; // essais d'un rappel en échec ; au-delà, le rappel est abandonné
const LIMITE_CHAMP = 1000; // un champ d'embed compte 1024 caractères au plus
const TAILLE_LOT_RAPPEL = 50; // mentions par message de rappel : au-delà, Discord refuse le message (2000 caractères, 100 personnes)

const horodatage = (date, style) => `<t:${Math.floor(date.getTime() / 1000)}:${style}>`;
const mention = (identifiant) => `<@${identifiant}>`;

// Places : vide = sans limite, sinon un nombre de 2 à 99. Renvoie { places }, ou null si la saisie est invalide.
function lirePlaces(texte) {
  const saisie = String(texte ?? "").trim();
  if (saisie === "") return { places: null };
  if (!/^\d{1,2}$/.test(saisie)) return null;
  const nombre = Number(saisie);
  return nombre >= PLACES_MIN && nombre <= PLACES_MAX ? { places: nombre } : null;
}

// Mentions d'une liste, tronquée si elle dépasse la limite d'un champ. Renvoie null s'il n'y a personne.
function listeMentions(identifiants) {
  if (identifiants.length === 0) return null;
  let texte = "";
  for (const [indice, identifiant] of identifiants.entries()) {
    const ajout = texte ? ` ${mention(identifiant)}` : mention(identifiant);
    if (texte.length + ajout.length > LIMITE_CHAMP) return `${texte} … et ${identifiants.length - indice} autre(s)`;
    texte += ajout;
  }
  return texte;
}

// Embed de la session : titre selon l'état, quand, organisateur, places et les deux listes d'inscrits.
function embedSession(session) {
  const titre = session.annulee
    ? `❌丨${enGras("Session annulée")}`
    : session.termine
      ? `🏁丨${enGras("Session terminée")}`
      : `🎮丨${enGras("Session planifiée")}`;
  const embed = new EmbedBuilder()
    .setColor(COULEUR)
    .setTitle(titre)
    .setDescription(`**${session.titre}**${session.precisions ? `\n${session.precisions}` : ""}`)
    .addFields(
      { name: "Quand", value: `${horodatage(session.debut, "f")} (${horodatage(session.debut, "R")})`, inline: true },
      { name: "Organisateur", value: mention(session.organisateurId), inline: true },
      {
        name: "Places",
        value: session.places ? `${session.viens.length} / ${session.places}` : `${session.viens.length} inscrit(s), sans limite`,
        inline: true,
      },
      { name: `Je viens (${session.viens.length})`, value: listeMentions(session.viens) ?? "Personne pour l'instant." },
      { name: `Peut-être (${session.peutEtre.length})`, value: listeMentions(session.peutEtre) ?? "Personne." }
    );
  if (!session.termine) embed.setFooter({ text: "Les personnes inscrites reçoivent un rappel 15 minutes avant le début." });
  return embed;
}

// Boutons « Je viens », « Peut-être », « Quitter » et « Annuler la session ». Tous sont désactivés une fois la session close.
function composantsSession(session) {
  const inactif = Boolean(session.termine);
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`${PREFIXE_REPONSE}viens`)
        .setLabel("Je viens")
        .setEmoji("✅")
        .setStyle(ButtonStyle.Success)
        .setDisabled(inactif),
      new ButtonBuilder()
        .setCustomId(`${PREFIXE_REPONSE}peut-etre`)
        .setLabel("Peut-être")
        .setEmoji("❔")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(inactif),
      new ButtonBuilder()
        .setCustomId(`${PREFIXE_REPONSE}quitter`)
        .setLabel("Quitter")
        .setEmoji("↩️")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(inactif),
      new ButtonBuilder()
        .setCustomId(ID_ANNULER)
        .setLabel("Annuler la session")
        .setEmoji("✖️")
        .setStyle(ButtonStyle.Danger)
        .setDisabled(inactif)
    ),
  ];
}

async function trouverSalon(bot, identifiant) {
  return bot.channels.cache.get(identifiant) ?? bot.channels.fetch(identifiant).catch(() => null);
}

// Remplace l'embed et les boutons du message de la session : utilisé quand la session est close automatiquement.
async function mettreAJourMessage(bot, session) {
  const salon = await trouverSalon(bot, session.channelId);
  if (!salon) return;
  const message = await salon.messages.fetch(session.messageId).catch(() => null);
  if (message) await message.edit({ embeds: [embedSession(session)], components: composantsSession(session) }).catch(() => null);
}

// Rappel dans le salon de la session. Seules les personnes inscrites « Je viens » sont notifiées, par lots de 50 :
// un message ne peut pas dépasser 2000 caractères, ni notifier plus de 100 personnes.
async function envoyerRappel(bot, session) {
  if (session.viens.length === 0) return;
  const salon = await trouverSalon(bot, session.channelId);
  if (!salon) throw new Error(`salon ${session.channelId} introuvable`);
  let envoyes = 0;
  for (let debutLot = 0; debutLot < session.viens.length; debutLot += TAILLE_LOT_RAPPEL) {
    const lot = session.viens.slice(debutLot, debutLot + TAILLE_LOT_RAPPEL);
    const entete = debutLot === 0 ? `⏰丨${enGras("Rappel")} : « ${session.titre} » commence ${horodatage(session.debut, "R")}.\n` : "";
    try {
      await salon.send({ content: `${entete}${lot.map(mention).join(" ")}`, allowedMentions: { users: lot } });
      envoyes += 1;
    } catch (erreur) {
      // Si le premier envoi échoue, rien n'est parti : l'erreur remonte et le rappel sera repris.
      if (envoyes === 0) throw erreur;
      // Une partie est déjà partie : on s'arrête sans renvoyer ce qui a été notifié (pas de doublon de mentions).
      console.error("[SESSION] Rappel partiel :", erreur?.message ?? erreur);
      return;
    }
  }
}

// Un rappel qui n'a pas pu partir est rendu à la passe suivante : son drapeau repasse à faux et la tentative est comptée.
// La première requête ne le reprend plus au-delà de TENTATIVES_RAPPEL_MAX essais.
async function libererRappel(session, erreur) {
  console.error("[SESSION] Rappel impossible :", erreur?.message ?? erreur);
  await SessionPlanifiee.updateOne({ _id: session._id }, { $set: { rappelEnvoye: false }, $inc: { tentativesRappel: 1 } })
    .catch((erreurBase) => console.error("[SESSION] Rappel non rendu :", erreurBase?.message ?? erreurBase));
}

// Un passage : rappels pour les sessions qui commencent dans 15 minutes ou moins, puis clôture de celles
// commencées depuis plus de 3 heures. La réclamation est atomique : un second passage n'envoie pas le même rappel.
// Un rappel qui échoue est repris à la passe suivante, trois essais au plus.
async function rappelerSessions(bot, maintenant = Date.now()) {
  // Rappelées : les sessions qui commencent dans 15 minutes au plus, et celles qui ont commencé il y a moins de 15 minutes.
  // Une session plus ancienne n'est pas rappelée : après une longue coupure du bot, on ne notifie pas des sessions déjà passées.
  // Une session sans inscrit n'est pas réclamée : son rappel part à la première passe où quelqu'un est inscrit.
  const proches = await SessionPlanifiee.find({
    termine: false,
    rappelEnvoye: false,
    tentativesRappel: { $lt: TENTATIVES_RAPPEL_MAX },
    debut: { $gte: new Date(maintenant - RAPPEL_AVANT_MS), $lte: new Date(maintenant + RAPPEL_AVANT_MS) },
  }).limit(LIMITE_PASSAGE);

  for (const session of proches) {
    const reclamee = await SessionPlanifiee.findOneAndUpdate(
      { _id: session._id, rappelEnvoye: false, termine: false, "viens.0": { $exists: true } },
      { $set: { rappelEnvoye: true } },
      { returnDocument: 'after' }
    );
    if (!reclamee) continue;
    await envoyerRappel(bot, reclamee).catch((erreur) => libererRappel(reclamee, erreur));
  }

  const passees = await SessionPlanifiee.find({
    termine: false,
    debut: { $lte: new Date(maintenant - CLOTURE_APRES_DEBUT_MS) },
  }).limit(LIMITE_PASSAGE);

  for (const session of passees) {
    const cloturee = await SessionPlanifiee.findOneAndUpdate(
      { _id: session._id, termine: false },
      { $set: { termine: true } },
      { returnDocument: 'after' }
    );
    if (!cloturee) continue;
    await mettreAJourMessage(bot, cloturee).catch((erreur) => console.error("[SESSION] Clôture impossible :", erreur?.message ?? erreur));
  }
}

module.exports = {
  PLACES_MAX,
  PREFIXE_REPONSE,
  ID_ANNULER,
  horodatage,
  lirePlaces,
  listeMentions,
  embedSession,
  composantsSession,
  rappelerSessions,
};
