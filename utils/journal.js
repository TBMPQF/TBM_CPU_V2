"use strict";
// Journal de modération : les sanctions, les retraits et les événements audités partent dans le salon des logs du serveur.
// Chaque signal a sa clé. /setconfig (catégorie Log) coche ou décoche les journaux : les journaux décochés sont listés dans
// journauxDesactives de la configuration du serveur. Un signal absent de cette liste reste actif.
const { ActionRowBuilder, EmbedBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder } = require("discord.js");
const ServerConfig = require("../models/serverConfig");

const LIMITE_VALEUR = 1024;
// Préfixe des identifiants des menus de /setconfig (LOG_JOURNAUX_MODERATION, …). L'ancien menu unique, LOG_JOURNAUX, reste reconnu.
const ID_MENU_JOURNAUX = "LOG_JOURNAUX";

// Tous les signaux qui partent dans le salon des logs. /setconfig les range en trois menus par thème (MENUS_JOURNAUX).
const JOURNAUX = Object.freeze([
  { cle: "modifications", libelle: "Messages modifiés", description: "Ancien et nouveau texte d'un message modifié", emoji: "✏️" },
  { cle: "bannissements", libelle: "Bannissements", description: "Bannissements faits hors du bot", emoji: "🔨" },
  { cle: "debannissements", libelle: "Débannissements", description: "Membres débannis depuis Discord", emoji: "✅" },
  { cle: "departs", libelle: "Départs", description: "Légende perdue quand un membre quitte le serveur", emoji: "🥀" },
  { cle: "sanctions", libelle: "Sanctions", description: "Sanctions appliquées depuis le menu de modération", emoji: "⚖️" },
  { cle: "avertissementsRetires", libelle: "Retraits d'avertissement", description: "Avertissements retirés par la modération", emoji: "↩️" },
  { cle: "demutes", libelle: "Démutes", description: "Démutes validés avec le bouton d'unmute", emoji: "🤘" },
  { cle: "automod", libelle: "Automod", description: "Avertissements automatiques, avec demande d'unmute", emoji: "🤖" },
  { cle: "mutesSpam", libelle: "Mutes pour spam", description: "Mutes automatiques pour spam de mentions globales", emoji: "🔇" },
  { cle: "antiRaid", libelle: "Anti-raid", description: "Comptes récents bannis pendant une vague d'arrivées", emoji: "🛡️" },
  { cle: "suggestions", libelle: "Suggestions", description: "Votes, acceptations, refus et suppressions", emoji: "💡" },
  { cle: "daily", libelle: "Bonus quotidien", description: "Chaque récupération du bonus quotidien", emoji: "📅" },
  { cle: "rattrapageXp", libelle: "Rattrapage en XP", description: "Rattrapages du daily payés en XP", emoji: "⏪" },
  { cle: "rattrapageFalconix", libelle: "Rattrapage en Falconix", description: "Rattrapages du daily payés en Falconix", emoji: "💠" },
  { cle: "descenteNiveau", libelle: "Descente de niveau", description: "Perte d'XP qui fait redescendre le niveau ou le prestige (pari du chifoumi, malus du Daily)", emoji: "📉" },
  { cle: "boutique", libelle: "Boutique", description: "Chaque achat réussi dans la boutique", emoji: "🛒" },
  { cle: "falconixAdmin", libelle: "Ajustements Falconix", description: "Chaque ajout ou retrait de Falconix fait par un administrateur", emoji: "🪙" },
  { cle: "conformite", libelle: "Conformité", description: "Expulsions automatiques pour règlement ou rôle manquant", emoji: "📜" },
  { cle: "tickets", libelle: "Tickets fermés", description: "Transcript de chaque ticket fermé", emoji: "🧾" },
  { cle: "erreurs", libelle: "Erreurs", description: "Rapport d'erreurs du fil ERROR, mis à jour toutes les 5 h", emoji: "🛠️" },
  { cle: "connexion", libelle: "Connexion du bot", description: "Message « Je viens tout juste de me connecter »", emoji: "🟢" },
]);
const CLES_JOURNAUX = Object.freeze(JOURNAUX.map((journal) => journal.cle));

// Les journaux rangés par thème dans /setconfig : un menu par thème, chaque journal dans un seul menu, et chaque menu sous la
// limite de 25 options de Discord. Les trois menus couvrent les vingt journaux.
const MENUS_JOURNAUX = Object.freeze([
  {
    id: "LOG_JOURNAUX_MODERATION",
    titre: "𝐌odération",
    emoji: "🛡️",
    cles: Object.freeze([
      "modifications", "bannissements", "debannissements", "sanctions", "avertissementsRetires",
      "demutes", "automod", "mutesSpam", "antiRaid", "conformite",
    ]),
  },
  {
    id: "LOG_JOURNAUX_ECONOMIE",
    titre: "𝐄conomie",
    emoji: "💰",
    cles: Object.freeze(["daily", "rattrapageXp", "rattrapageFalconix", "descenteNiveau", "boutique", "falconixAdmin"]),
  },
  {
    id: "LOG_JOURNAUX_COMMUNAUTE",
    titre: "𝐂ommunauté & bot",
    emoji: "🌐",
    cles: Object.freeze(["departs", "suggestions", "tickets", "erreurs", "connexion"]),
  },
]);

// Coupe un texte trop long et ajoute « … » : un champ d'embed a une taille maximale.
function tronquer(texte, longueur) {
  return texte.length > longueur ? `${texte.slice(0, longueur - 1)}…` : texte;
}

// Embed d'une entrée du journal, signé par la personne concernée (modératrice ou auteure du message).
function embedModeration({ titre, auteur, champs = [], couleur = "Red" }) {
  return new EmbedBuilder()
    .setAuthor({ name: auteur.username, iconURL: auteur.displayAvatarURL({ dynamic: true }) })
    .setTitle(titre.slice(0, 256))
    .addFields(
      champs
        .filter((champ) => champ.value)
        .map((champ) => ({
          name: champ.name,
          value: String(champ.value).slice(0, LIMITE_VALEUR),
          inline: Boolean(champ.inline),
        }))
    )
    .setColor(couleur)
    .setTimestamp();
}

// Vrai si le journal n'a pas été coupé dans /setconfig. Sans configuration, ou pour une clé inconnue, le journal reste actif.
function journalActif(configuration, cle) {
  return !(configuration?.journauxDesactives ?? []).includes(cle);
}

// Envoie l'embed dans le salon des logs. Renvoie false si le salon n'est pas configuré, introuvable ou si le journal est coupé,
// sans lever d'erreur.
async function envoyerJournal(guild, embed, cle) {
  try {
    const configuration = await ServerConfig.findOne({ serverID: guild.id });
    if (!configuration?.logChannelID || !journalActif(configuration, cle)) return false;
    const salon = guild.channels.cache.get(configuration.logChannelID);
    if (!salon) return false;
    await salon.send({ embeds: [embed] });
    return true;
  } catch (erreur) {
    console.error("[JOURNAL] Envoi impossible :", erreur?.message ?? erreur);
    return false;
  }
}

// Les trois menus des journaux de /setconfig (catégorie Log), un par thème : une rangée chacun. Une case cochée = journal actif.
function construireLignesJournaux(journauxDesactives = []) {
  return MENUS_JOURNAUX.map((theme) => {
    const journaux = JOURNAUX.filter((journal) => theme.cles.includes(journal.cle));
    const menu = new StringSelectMenuBuilder()
      .setCustomId(theme.id)
      .setPlaceholder(`丨${theme.titre} : coche ceux que tu veux garder`)
      .setMinValues(0)
      .setMaxValues(journaux.length)
      .addOptions(
        journaux.map((journal) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(journal.libelle)
            .setDescription(journal.description)
            .setValue(journal.cle)
            .setEmoji(journal.emoji)
            .setDefault(!journauxDesactives.includes(journal.cle))
        )
      );

    return new ActionRowBuilder().addComponents(menu);
  });
}

module.exports = {
  JOURNAUX,
  CLES_JOURNAUX,
  ID_MENU_JOURNAUX,
  MENUS_JOURNAUX,
  journalActif,
  embedModeration,
  envoyerJournal,
  tronquer,
  construireLignesJournaux,
};
