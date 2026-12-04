"use strict";
// Boutique des membres : vitrine (menu déroulant), achat avec débit atomique, effets et expiration des rôles temporaires.
const { ActionRowBuilder, EmbedBuilder, MessageFlags, StringSelectMenuBuilder } = require("discord.js");
const Boutique = require("../models/boutique");
const User = require("../models/experience");
const bingo = require("../bingoFunctions");
const { enGras } = require("./typographie");
const {
  HEURE_MS,
  TITRE_PAR_DEFAUT,
  catalogueParDefaut,
  etatPour,
  exigeRole,
  formaterDuree,
  formaterFalconix,
  libelleType,
} = require("./boutiqueCatalogue");

const COULEUR = "#c9a227";
const BOUTON_OUVRIR = "BOUTIQUE_OUVRIR"; // bouton « Boutique » sous la carte /rank
const CHOIX_ACHAT = "BOUTIQUE_ACHAT"; // menu déroulant de la vitrine

const unix = (date) => Math.floor(new Date(date).getTime() / 1000);
const tronquer = (texte, max) => (texte.length > max ? `${texte.slice(0, max - 1)}…` : texte);

// Boutique du serveur. Sans configuration, le catalogue par défaut est utilisé sans rien enregistrer.
async function chargerBoutique(serverID) {
  const enregistree = await Boutique.findOne({ serverID }).lean();
  if (enregistree) {
    return {
      ...enregistree,
      titre: enregistree.titre || TITRE_PAR_DEFAUT,
      imageURL: enregistree.imageURL || null,
      articles: enregistree.articles ?? [],
      personnalisee: true,
    };
  }
  return { serverID, titre: TITRE_PAR_DEFAUT, imageURL: null, articles: catalogueParDefaut(), personnalisee: false };
}

function statutAffiche(article, etat, jetons) {
  switch (etat.statut) {
    case "disponible": {
      const suffixe = article.type === "jeton_rattrapage" && jetons > 0 ? ` · tu en as ${jetons}` : "";
      return `**${formaterFalconix(article.prix)} Falconix**${suffixe}`;
    }
    case "possede":
      return "✅ déjà possédé";
    case "actif":
      return `⏳ actif, fin <t:${unix(etat.expireLe)}:R>`;
    default:
      return "🔒 indisponible pour le moment";
  }
}

// Vitrine personnelle : chaque membre voit son solde et seulement les articles qu'il peut encore acheter.
function construireVitrine({ boutique, profil, guild, maintenant = new Date() }) {
  const solde = Number(profil?.falconix) || 0;
  const jetons = Number(profil?.jetonsRattrapage) || 0;
  const lignes = [];
  const choix = [];

  for (const article of boutique.articles) {
    const etat = etatPour(article, profil, maintenant);
    if (etat.statut === "inactif") continue; // un article en pause n'est pas montré aux membres
    const nom = `${article.emoji ? `${article.emoji} ` : ""}${article.nom}`;
    lignes.push(`**${nom}** — ${statutAffiche(article, etat, jetons)}\n↳ ${article.description || libelleType(article.type)}`);
    if (etat.disponible) {
      choix.push({
        label: tronquer(nom, 100),
        description: tronquer(`${formaterFalconix(article.prix)} Falconix · ${libelleType(article.type)}`, 100),
        value: article.articleID,
      });
    }
  }

  const soldeTexte =
    `💰 **Ton solde** : ${formaterFalconix(solde)} Falconix` +
    (jetons > 0 ? ` · 🎟️ ${jetons} jeton${jetons > 1 ? "s" : ""} de rattrapage` : "");
  const corps = lignes.length ? lignes.join("\n\n") : "*Rien à acheter pour le moment. Reviens plus tard, pilote.*";

  const embed = new EmbedBuilder()
    .setTitle(`🛒 ${enGras(boutique.titre || TITRE_PAR_DEFAUT)}`)
    .setDescription(tronquer(`${soldeTexte}\n\n${corps}`, 4000))
    .setColor(COULEUR);
  const icone = guild?.iconURL?.({ size: 128 });
  if (icone) embed.setThumbnail(icone);
  if (boutique.imageURL) embed.setImage(boutique.imageURL);

  const composants = choix.length
    ? [
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(CHOIX_ACHAT)
            .setPlaceholder("Choisis un article à acheter")
            .addOptions(choix.slice(0, 25))
        ),
      ]
    : [];
  return { embeds: [embed], components: composants };
}

async function ouvrirBoutique(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const serverID = interaction.guild.id;
  const [boutique, profil] = await Promise.all([
    chargerBoutique(serverID),
    User.findOne({ userID: interaction.user.id, serverID }),
  ]);
  if (!profil) {
    return interaction.editReply({
      content: "Envoie quelques messages sur le serveur d'abord : la boutique s'ouvre une fois ton profil créé.",
    });
  }
  return interaction.editReply(construireVitrine({ boutique, profil, guild: interaction.guild }));
}

function messageRefus(etat) {
  switch (etat.statut) {
    case "inactif":
      return "Cet article n'est plus disponible.";
    case "non_configure":
      return "Cet article n'est pas encore configuré par les administrateurs.";
    case "possede":
      return "Tu possèdes déjà cet article.";
    case "actif":
      return `Cet article est déjà actif pour toi (fin <t:${unix(etat.expireLe)}:R>).`;
    default:
      return "Cet article ne peut pas être acheté pour le moment.";
  }
}

// Donne le rôle au membre. Une erreur (rôle introuvable, bot trop bas dans la hiérarchie) annule l'achat.
async function ajouterRole(guild, membreID, roleID) {
  const role = guild.roles.cache.get(roleID) ?? (await guild.roles.fetch(roleID).catch(() => null));
  if (!role) throw new Error(`rôle ${roleID} introuvable sur le serveur`);
  const membre = await guild.members.fetch(membreID);
  await membre.roles.add(role);
  return role;
}

// Applique l'effet d'un article et renvoie le message de confirmation pour le membre.
async function appliquerArticle({ article, guild, membreID, bot, maintenant = new Date() }) {
  const filtre = { userID: membreID, serverID: guild.id };
  const achat = { articleID: article.articleID, achatLe: maintenant };

  switch (article.type) {
    case "role_permanent": {
      const role = await ajouterRole(guild, membreID, article.roleID);
      await User.updateOne(filtre, { $push: { achats: { ...achat, roleID: role.id } } });
      return `Rôle **${role.name}** débloqué à vie !`;
    }
    case "role_temporaire": {
      const expireLe = new Date(maintenant.getTime() + article.dureeHeures * HEURE_MS);
      const role = await ajouterRole(guild, membreID, article.roleID);
      await User.updateOne(filtre, { $push: { achats: { ...achat, expireLe, roleID: role.id } } });
      return `Rôle **${role.name}** actif pendant ${formaterDuree(article.dureeHeures)}, fin <t:${unix(expireLe)}:R>.`;
    }
    case "boost_xp": {
      const expireLe = new Date(maintenant.getTime() + article.dureeHeures * HEURE_MS);
      const multiplicateur = article.valeur || 2;
      await User.updateOne(filtre, { $set: { boostXpJusqua: expireLe, boostXpMultiplicateur: multiplicateur } });
      return `Ton XP est multipliée par **${multiplicateur}** jusqu'à <t:${unix(expireLe)}:f>.`;
    }
    case "jeton_rattrapage": {
      const jetons = article.valeur || 1;
      await User.updateOne(filtre, { $inc: { jetonsRattrapage: jetons } });
      return `Tu reçois **${jetons}** jeton${jetons > 1 ? "s" : ""} de rattrapage 🎟️ : utilise-le pour rattraper un Daily manqué sans Falconix.`;
    }
    case "coffre": {
      const gain = 1 + Math.floor(Math.random() * (article.valeur || 300));
      await bingo.ajouterXPUtilisateur(membreID, guild.id, gain, bot);
      return `🎁 Le coffre contenait **${gain} XP** !`;
    }
    default:
      throw new Error(`type d'article inconnu : ${article.type}`);
  }
}

async function acheter(interaction, bot) {
  await interaction.deferUpdate();
  const serverID = interaction.guild.id;
  const membreID = interaction.user.id;
  const boutique = await chargerBoutique(serverID);

  // Après chaque tentative, la vitrine est redessinée avec le solde à jour ; le résultat part en message éphémère.
  const repondre = async (message) => {
    const profilActuel = await User.findOne({ userID: membreID, serverID });
    await interaction.editReply(construireVitrine({ boutique, profil: profilActuel, guild: interaction.guild }));
    if (message) await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral });
  };

  const article = boutique.articles.find((a) => a.articleID === interaction.values[0]);
  if (!article) return repondre("Cet article n'est plus disponible.");

  const profil = await User.findOne({ userID: membreID, serverID });
  if (!profil) return repondre("Envoie quelques messages sur le serveur d'abord : ton profil n'existe pas encore.");

  const maintenant = new Date();
  const etat = etatPour(article, profil, maintenant);
  if (!etat.disponible) return repondre(messageRefus(etat));

  const solde = Number(profil.falconix) || 0;
  if (solde < article.prix) {
    return repondre(`Il te manque **${formaterFalconix(article.prix - solde)} Falconix** pour cet article.`);
  }

  // Débit atomique : le filtre sur le solde empêche deux achats simultanés de passer sous zéro.
  const debite = await User.findOneAndUpdate(
    { userID: membreID, serverID, falconix: { $gte: article.prix } },
    { $inc: { falconix: -article.prix } },
    { new: true }
  );
  if (!debite) return repondre("Ton solde a changé entre-temps : réessaie.");

  try {
    const bilan = await appliquerArticle({ article, guild: interaction.guild, membreID, bot, maintenant });
    return repondre(bilan);
  } catch (erreur) {
    await User.updateOne({ userID: membreID, serverID }, { $inc: { falconix: article.prix } });
    console.error(`[BOUTIQUE] Achat annulé (« ${article.nom} », serveur ${serverID}) :`, erreur);
    const indice = exigeRole(article.type) ? " Vérifie que le bot peut attribuer ce rôle : son rôle doit être au-dessus." : "";
    return repondre(`L'achat n'a pas pu être appliqué, tes Falconix t'ont été rendus.${indice}`);
  }
}

// Planificateur (toutes les 10 minutes) : retire les rôles temporaires arrivés à échéance.
async function expirerEffetsBoutique(bot, maintenant = Date.now()) {
  const limite = new Date(maintenant);
  const profils = await User.find({ achats: { $elemMatch: { expireLe: { $lte: limite } } } }).lean();

  for (const profil of profils) {
    const expires = profil.achats.filter((a) => a.expireLe && new Date(a.expireLe) <= limite);
    for (const achat of expires) {
      try {
        await User.updateOne({ _id: profil._id }, { $pull: { achats: { _id: achat._id } } });

        // Le rôle reste en place si un autre achat encore valable l'attribue.
        const encoreAttribue = profil.achats.some(
          (a) =>
            String(a._id) !== String(achat._id) &&
            a.roleID === achat.roleID &&
            (!a.expireLe || new Date(a.expireLe) > limite)
        );
        if (!achat.roleID || encoreAttribue) continue;

        const guild = bot.guilds.cache.get(profil.serverID);
        const membre = await guild?.members.fetch(profil.userID).catch(() => null);
        await membre?.roles.remove(achat.roleID).catch(() => {});
      } catch (erreur) {
        console.error(`[BOUTIQUE] Expiration impossible pour ${profil.userID} (serveur ${profil.serverID}) :`, erreur);
      }
    }
  }
}

// Interactions des membres : bouton « Boutique » de /rank et menu d'achat. Les réglages admin passent par utils/boutiqueAdmin.js.
async function gererBoutique(interaction, bot) {
  if (!interaction.guild) return;
  if (interaction.isButton() && interaction.customId === BOUTON_OUVRIR) return ouvrirBoutique(interaction);
  if (interaction.isStringSelectMenu() && interaction.customId === CHOIX_ACHAT) return acheter(interaction, bot);
  return undefined;
}

module.exports = {
  BOUTON_OUVRIR,
  chargerBoutique,
  construireVitrine,
  appliquerArticle,
  expirerEffetsBoutique,
  gererBoutique,
};
