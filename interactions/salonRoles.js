// Salon des rôles : panneau public et réglages de /setconfig.
// Le panneau est édité sur place (jamais reposté) ; les membres cochent leurs rôles dans un menu éphémère.
const { ChannelType, MessageFlags, PermissionFlagsBits } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const ServerRoleMenu = require("../models/serverRoleMenu");
const messagesRandom = require("../models/messageRandom");
const { reinitialiserMenu } = require("../utils/menuReset");
const regles = require("../utils/salonRoles");

const EPHEMERE = MessageFlags.Ephemeral;

// Anciens boutons de /setconfig : ils ne font plus rien, on demande de rouvrir l'écran.
const ANCIENS_IDS = new Set([
  "ROLECHANNEL_BUTTON",
  "ROLECHANNEL_PUSH",
  "ROLECHANNEL_LISTE",
  "ROLECHANNEL_ADD",
  "ROLECHANNEL_REMOVE",
  "ROLECHANNEL_SELECT_REMOVE",
  "ROLECHANNEL_DESAC",
]);

// Permissions nécessaires pour publier le panneau dans le salon des rôles.
const PERMISSIONS_SALON = {
  ViewChannel: "voir le salon",
  SendMessages: "envoyer des messages",
  EmbedLinks: "intégrer des liens",
  ReadMessageHistory: "lire l'historique",
};

class ErreurSalonRoles extends Error {}

// Point d'entrée depuis interactionCreate. Renvoie true si l'interaction appartient au salon des rôles.
async function gererSalonRoles(interaction) {
  const id = interaction.customId;
  if (!id) return false;

  // Ancien menu public : il reste visible tant qu'il n'a pas été remplacé par le panneau.
  if (id === "Role_Menu") {
    await traiterMenuLegacy(interaction);
    return true;
  }

  if (!id.startsWith("ROLECHANNEL_") && !id.startsWith("ROLEPANEL_")) return false;
  if (!interaction.guild) return false;

  if (ANCIENS_IDS.has(id)) {
    await interaction.reply({ content: "Cet écran a été mis à jour : rouvre `/setconfig` → **Rôles Menu**.", flags: EPHEMERE });
    return true;
  }

  // Côté membres : bouton du panneau et menus éphémères
  if (id === regles.ID_OUVRIR_PANNEAU) {
    await ouvrirPanneauMembre(interaction);
    return true;
  }
  if (id.startsWith("ROLEPANEL_CAT|")) {
    await choisirRolesMembre(interaction);
    return true;
  }

  // Côté administrateurs : /setconfig → Rôles Menu
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    await interaction.reply({ content: "Seuls les administrateurs peuvent gérer le salon des rôles.", flags: EPHEMERE });
    return true;
  }
  await gererAdmin(interaction);
  return true;
}

// ---------- Côté membres ----------

// Les rôles que je peux attribuer, par catégorie : ce que le membre voit dans le panneau.
function categoriesVisibles(guild, doc, moi) {
  return regles.categoriesAffichees(
    doc?.menus,
    (roleId) => regles.raisonRoleRefuse(guild, guild.roles.cache.get(roleId) ?? null, moi) === null,
  );
}

async function ouvrirPanneauMembre(interaction) {
  const guild = interaction.guild;
  const doc = await ServerRoleMenu.findOne({ serverID: guild.id });
  const categories = categoriesVisibles(guild, doc, await moiDansServeur(guild));
  if (!categories.length) {
    return interaction.reply({ content: "Aucun rôle n'est proposé pour le moment.", flags: EPHEMERE });
  }
  const membre = await guild.members.fetch(interaction.user.id);
  return interaction.reply({
    content: regles.TEXTE_MEMBRE,
    components: regles.construireMenusMembre(categories, new Set(membre.roles.cache.keys())),
    flags: EPHEMERE,
  });
}

// Un menu par catégorie : la différence entre ce qui est coché et ce que le membre possède est appliquée.
async function choisirRolesMembre(interaction) {
  await interaction.deferUpdate();
  const guild = interaction.guild;
  const menuId = interaction.customId.split("|")[1];
  const doc = await ServerRoleMenu.findOne({ serverID: guild.id });
  const categories = categoriesVisibles(guild, doc, await moiDansServeur(guild));
  const categorie = categories.find((c) => c.id === menuId);
  if (!categorie) {
    return interaction.editReply({
      content: "Cette liste a changé depuis que tu l'as ouverte : rouvre « Choisir mes rôles ».",
      components: [],
    });
  }

  const membre = await guild.members.fetch(interaction.user.id);
  const possedes = new Set(membre.roles.cache.keys());
  const { ajouter, retirer } = regles.calculerChangements({
    choisis: new Set(interaction.values),
    possedes,
    autorises: categorie.roles.map((r) => r.roleId),
  });

  const ajoutes = [];
  const retires = [];
  const echecs = [];
  for (const roleId of ajouter) {
    try {
      await membre.roles.add(roleId, "Panneau des rôles");
      ajoutes.push(roleId);
      possedes.add(roleId);
    } catch (erreur) {
      console.error(`[SALON ROLES] Ajout impossible (${roleId}) :`, erreur);
      echecs.push(roleId);
    }
  }
  for (const roleId of retirer) {
    try {
      await membre.roles.remove(roleId, "Panneau des rôles");
      retires.push(roleId);
      possedes.delete(roleId);
    } catch (erreur) {
      console.error(`[SALON ROLES] Retrait impossible (${roleId}) :`, erreur);
      echecs.push(roleId);
    }
  }

  const nomDe = (roleId) => categorie.roles.find((r) => r.roleId === roleId)?.libelle ?? "rôle";
  const resume = regles.resumeModification({
    ajoutes: ajoutes.map(nomDe),
    retires: retires.map(nomDe),
    echecs: echecs.map(nomDe),
  });
  return interaction.editReply({
    content: `${regles.TEXTE_MEMBRE}\n\n${resume}`,
    components: regles.construireMenusMembre(categories, possedes),
  });
}

// Ancien menu public (un seul rôle par choix). Il ne donne que des rôles encore proposés dans le panneau.
async function traiterMenuLegacy(interaction) {
  const guild = interaction.guild;
  reinitialiserMenu(interaction); // le menu public revient à sa version de base
  const roleId = interaction.values[0];
  const doc = await ServerRoleMenu.findOne({ serverID: guild.id });
  if (!regles.trouverRole(doc?.menus, roleId)) {
    return interaction.reply({ content: "Ce rôle n'est plus proposé. Utilise le panneau du salon des rôles.", flags: EPHEMERE });
  }

  const role = guild.roles.cache.get(roleId) ?? null;
  const raison = regles.raisonRoleRefuse(guild, role, await moiDansServeur(guild));
  if (raison) {
    return interaction.reply({ content: `⚠️ Impossible de proposer ce rôle : ${raison}.`, flags: EPHEMERE });
  }

  try {
    const membre = await guild.members.fetch(interaction.user.id);
    if (membre.roles.cache.has(roleId)) {
      await membre.roles.remove(roleId);
      return interaction.reply({ content: `Le rôle **${role.name}** t'a été retiré.`, flags: EPHEMERE });
    }
    await membre.roles.add(roleId);
    return interaction.reply({ content: `Tu as récupéré le rôle **${role.name}**.`, flags: EPHEMERE });
  } catch (erreur) {
    console.error("[SALON ROLES] Erreur sur un rôle de l'ancien menu :", erreur);
    return interaction.reply({ content: "Une erreur est survenue lors de la gestion de ce rôle.", flags: EPHEMERE });
  }
}

// ---------- Côté administrateurs (/setconfig → Rôles Menu) ----------

async function moiDansServeur(guild) {
  return guild.members.me ?? (await guild.members.fetch(guild.client.user.id).catch(() => null));
}

// Écran principal, appelé par /setconfig et après chaque action.
async function vueSalonRoles(guild, note = null) {
  const config = await ServerConfig.findOne({ serverID: guild.id });
  const doc = await ServerRoleMenu.findOne({ serverID: guild.id });
  const menus = doc?.menus ?? [];
  return regles.construireVueAdmin({
    salonDefini: Boolean(config?.roleChannelID),
    salonNom: config?.roleChannelName || "inconnu",
    menus,
    statut: regles.statutPanneau(config, doc),
    avertissements: regles.avertissementsRoles(guild, menus, await moiDansServeur(guild)),
    note,
  });
}

async function afficherAccueil(interaction, note = null) {
  return majEcran(interaction, await vueSalonRoles(interaction.guild, note));
}

// Met à jour l'écran admin, que l'interaction ait été différée ou non.
async function majEcran(interaction, payload) {
  return interaction.deferred || interaction.replied
    ? interaction.editReply(payload)
    : interaction.update(payload);
}

// Une fenêtre ouverte depuis le message de /setconfig redessine ce message ; sinon on répond en éphémère.
async function repondreModale(interaction, payload) {
  if (interaction.isFromMessage()) return interaction.update(payload);
  return interaction.reply({ ...payload, flags: EPHEMERE });
}

async function gererAdmin(interaction) {
  const [cle, action, argument] = interaction.customId.split("|");
  switch (cle) {
    case "ROLECHANNEL_ACCUEIL":
      return afficherAccueil(interaction);
    case "ROLECHANNEL_AJOUTER":
      return interaction.update(regles.vueEcranAjout());
    case "ROLECHANNEL_MODIFIER":
      return ecranChoixCategorie(interaction, "modifier");
    case "ROLECHANNEL_RETIRER":
      return ecranChoixCategorie(interaction, "retirer");
    case "ROLECHANNEL_CAT":
      return categorieChoisie(interaction, action);
    case "ROLECHANNEL_ROLES":
      return rolesChoisis(interaction, action, argument);
    case "ROLECHANNEL_ROLE":
      return roleChoisiPourAjout(interaction);
    case "ROLECHANNEL_MODAL":
      return traiterModal(interaction, action, argument);
    case "ROLECHANNEL_SALON":
      return interaction.update(regles.vueEcranSalon());
    case "ROLECHANNEL_SALON_SELECT":
      return salonChoisi(interaction);
    case "ROLECHANNEL_PUBLIER":
      return publierDepuisAdmin(interaction);
    case "ROLECHANNEL_RESET":
      return interaction.update(regles.vueEcranReset());
    case "ROLECHANNEL_RESET_OUI":
      return reinitialiserSalon(interaction);
    default:
      return afficherAccueil(interaction, "Cet écran n'est plus disponible.");
  }
}

function trouverMenu(doc, menuId) {
  return (doc?.menus ?? []).find((menu) => String(menu._id) === String(menuId)) ?? null;
}

async function ecranChoixCategorie(interaction, action) {
  const doc = await ServerRoleMenu.findOne({ serverID: interaction.guild.id });
  const menus = (doc?.menus ?? []).filter((menu) => menu.roles.length > 0);
  if (!menus.length) return afficherAccueil(interaction, "Aucun rôle dans le panneau pour l'instant.");
  if (menus.length === 1) return interaction.update(regles.vueEcranRoles(action, menus[0]));
  return interaction.update(regles.vueEcranCategories(action, menus));
}

async function categorieChoisie(interaction, action) {
  const doc = await ServerRoleMenu.findOne({ serverID: interaction.guild.id });
  const menu = trouverMenu(doc, interaction.values[0]);
  if (!menu) return afficherAccueil(interaction, "⚠️ Cette catégorie n'existe plus.");
  return interaction.update(regles.vueEcranRoles(action, menu));
}

// « modifier » ouvre la fenêtre du rôle. « retirer » retire les rôles cochés du panneau (pas du serveur).
async function rolesChoisis(interaction, action, menuId) {
  const doc = await ServerRoleMenu.findOne({ serverID: interaction.guild.id });
  const menu = trouverMenu(doc, menuId);
  if (!menu) return afficherAccueil(interaction, "⚠️ Cette catégorie n'existe plus.");

  if (action === "modifier") {
    const entree = menu.roles.find((r) => r.roleId === interaction.values[0]);
    if (!entree) return afficherAccueil(interaction, "⚠️ Ce rôle n'est plus dans le panneau.");
    const role = regles.lireRole(entree);
    return interaction.showModal(regles.construireModalRole("edition", role.roleId, {
      libelle: role.libelle,
      emoji: role.emoji,
      description: role.description,
      categorie: regles.nomCategorie(menu),
    }));
  }

  const retires = new Set(interaction.values);
  const avant = menu.roles.length;
  menu.roles = menu.roles.filter((r) => !retires.has(r.roleId));
  const nombre = avant - menu.roles.length;
  doc.menus = doc.menus.filter((m) => m.roles.length > 0);
  doc.panneauAJour = false;
  await doc.save();
  return afficherAccueil(
    interaction,
    `🗑️ ${nombre} rôle(s) retiré(s) du panneau. Les membres qui les ont gardent leurs rôles.`,
  );
}

async function roleChoisiPourAjout(interaction) {
  const guild = interaction.guild;
  const role = guild.roles.cache.get(interaction.values[0]) ?? null;
  const doc = await ServerRoleMenu.findOne({ serverID: guild.id });
  const erreur = regles.verifierRoleAjoutable(guild, role, await moiDansServeur(guild), doc?.menus ?? []);
  if (erreur) return afficherAccueil(interaction, `⚠️ ${erreur}`);

  // Une seule catégorie existante : on la propose par défaut.
  const menus = (doc?.menus ?? []).filter((menu) => menu.roles.length > 0);
  const categorie = menus.length === 1 ? regles.nomCategorie(menus[0]) : "";
  return interaction.showModal(regles.construireModalRole("ajout", role.id, { libelle: role.name, categorie }));
}

// Fenêtre d'ajout (action « ajout », argument = id du rôle) ou de modification (action « edition »).
async function traiterModal(interaction, action, argument) {
  const guild = interaction.guild;
  const saisie = regles.validerSaisieRole({
    libelle: interaction.fields.getTextInputValue("libelle"),
    emoji: interaction.fields.getTextInputValue("emoji"),
    description: interaction.fields.getTextInputValue("description"),
    categorie: interaction.fields.getTextInputValue("categorie"),
  }, (id) => guild.emojis.cache.has(id));
  if (!saisie.ok) return repondreModale(interaction, await vueSalonRoles(guild, `⚠️ ${saisie.erreur}`));

  const doc = (await ServerRoleMenu.findOne({ serverID: guild.id }))
    ?? (await ServerRoleMenu.create({ serverID: guild.id, serverName: guild.name, menus: [] }));
  return action === "ajout"
    ? ajouterRole(interaction, doc, argument, saisie.valeurs)
    : modifierRole(interaction, doc, argument, saisie.valeurs);
}

async function ajouterRole(interaction, doc, roleId, valeurs) {
  const guild = interaction.guild;
  const role = guild.roles.cache.get(roleId) ?? null;
  const erreur = regles.verifierRoleAjoutable(guild, role, await moiDansServeur(guild), doc.menus)
    ?? regles.verifierPlace(doc.menus, valeurs.categorie);
  if (erreur) return repondreModale(interaction, await vueSalonRoles(guild, `⚠️ ${erreur}`));

  const entree = {
    roleName: role.name,
    roleId: role.id,
    displayName: valeurs.libelle,
    emoji: valeurs.emoji,
    description: valeurs.description,
  };
  const cible = regles.trouverCategorie(doc.menus, valeurs.categorie);
  if (cible) cible.roles.push(entree);
  else doc.menus.push({ menuName: valeurs.categorie, roles: [entree] });
  doc.panneauAJour = false;
  await doc.save();
  return repondreModale(interaction, await vueSalonRoles(
    guild,
    `✅ **${valeurs.libelle}** ajouté dans « ${valeurs.categorie} ». Publie le panneau pour le mettre à jour.`,
  ));
}

async function modifierRole(interaction, doc, roleId, valeurs) {
  const guild = interaction.guild;
  const trouve = regles.trouverRole(doc.menus, roleId);
  if (!trouve) return repondreModale(interaction, await vueSalonRoles(guild, "⚠️ Ce rôle n'est plus dans le panneau."));

  const { menu, entree } = trouve;
  const role = guild.roles.cache.get(roleId) ?? null;
  const nouvelle = {
    roleName: role?.name ?? entree.roleName,
    roleId,
    displayName: valeurs.libelle,
    emoji: valeurs.emoji,
    description: valeurs.description,
  };

  const cible = regles.trouverCategorie(doc.menus, valeurs.categorie);
  const memeCategorie = cible !== null && String(cible._id) === String(menu._id);
  if (memeCategorie) {
    for (const [cle, valeur] of Object.entries(nouvelle)) entree[cle] = valeur;
  } else {
    // On retire d'abord : une catégorie vidée disparaît et libère sa place.
    menu.roles = menu.roles.filter((r) => r.roleId !== roleId);
    doc.menus = doc.menus.filter((m) => m.roles.length > 0);
    const erreur = regles.verifierPlace(doc.menus, valeurs.categorie);
    if (erreur) return repondreModale(interaction, await vueSalonRoles(guild, `⚠️ ${erreur}`));
    const cibleApres = regles.trouverCategorie(doc.menus, valeurs.categorie);
    if (cibleApres) cibleApres.roles.push(nouvelle);
    else doc.menus.push({ menuName: valeurs.categorie, roles: [nouvelle] });
  }

  doc.panneauAJour = false;
  await doc.save();
  return repondreModale(interaction, await vueSalonRoles(guild, `✅ **${valeurs.libelle}** modifié.`));
}

async function trouverSalon(guild, id) {
  return guild.channels.cache.get(id) ?? (await guild.channels.fetch(id).catch(() => null));
}

// Supprime un panneau déjà posté (best effort : s'il a disparu, il n'y a rien à faire).
async function supprimerPanneau(guild, salonId, messageId) {
  if (!salonId || !messageId) return;
  const salonAncien = await trouverSalon(guild, salonId);
  if (!salonAncien) return;
  const message = await salonAncien.messages.fetch(messageId).catch(() => null);
  if (message) await message.delete().catch(() => null);
}

async function salonChoisi(interaction) {
  await interaction.deferUpdate();
  const guild = interaction.guild;
  const salonCible = await trouverSalon(guild, interaction.values[0]);
  if (!salonCible || salonCible.type !== ChannelType.GuildText) {
    return majEcran(interaction, await vueSalonRoles(guild, "⚠️ Ce salon n'est pas un salon écrit."));
  }

  const ancien = await ServerConfig.findOne({ serverID: guild.id });
  const changement = ancien?.roleChannelID !== salonCible.id;
  await ServerConfig.findOneAndUpdate(
    { serverID: guild.id },
    { roleChannelID: salonCible.id, roleChannelName: salonCible.name },
    { upsert: true, returnDocument: 'after' },
  );

  // Changer de salon retire l'ancien panneau : il ne doit pas rester à deux endroits.
  if (changement) {
    const doc = await ServerRoleMenu.findOne({ serverID: guild.id });
    if (doc) {
      await supprimerPanneau(guild, doc.panneauChannelID, doc.panneauMessageID);
      doc.panneauMessageID = null;
      doc.panneauChannelID = null;
      doc.panneauAJour = false;
      await doc.save();
    }
  }
  return majEcran(interaction, await vueSalonRoles(
    guild,
    `📍 Salon défini : #${salonCible.name}. Publie le panneau pour l'afficher.`,
  ));
}

// Supprime les anciens panneaux du salon (ceux de cette version et l'ancien menu public), sauf celui qui vient d'être publié.
async function nettoyerAnciensPanneaux(salonCible, gardeId) {
  const messages = await salonCible.messages.fetch({ limit: 100 }).catch(() => null);
  if (!messages) return;
  const botId = salonCible.client.user.id;
  for (const message of messages.values()) {
    if (message.id === gardeId || message.author?.id !== botId) continue;
    const ids = message.components.flatMap((ligne) => ligne.components.map((composant) => composant.customId));
    if (ids.includes("Role_Menu") || ids.includes(regles.ID_OUVRIR_PANNEAU)) {
      await message.delete().catch(() => null);
    }
  }
}

// Publie ou met à jour le panneau. Le message existant est édité, jamais reposté.
async function publierPanneau(guild) {
  const config = await ServerConfig.findOne({ serverID: guild.id });
  const doc = await ServerRoleMenu.findOne({ serverID: guild.id });
  if (!config?.roleChannelID) throw new ErreurSalonRoles("Choisis d'abord le salon des rôles.");

  const moi = await moiDansServeur(guild);
  const salonCible = await trouverSalon(guild, config.roleChannelID);
  if (!salonCible || salonCible.type !== ChannelType.GuildText) {
    throw new ErreurSalonRoles("Le salon des rôles est introuvable ou n'est pas un salon écrit. Choisis-le à nouveau.");
  }
  const perms = moi ? salonCible.permissionsFor(moi) : null;
  const manquantes = Object.keys(PERMISSIONS_SALON).filter((p) => !perms?.has(PermissionFlagsBits[p]));
  if (manquantes.length) {
    throw new ErreurSalonRoles(`Il me manque des permissions dans #${salonCible.name} : ${manquantes.map((p) => PERMISSIONS_SALON[p]).join(", ")}.`);
  }

  const categories = categoriesVisibles(guild, doc, moi);
  if (!categories.length) {
    throw new ErreurSalonRoles("Aucun rôle attribuable à proposer. Ajoute un rôle et vérifie les avertissements.");
  }

  const panneau = regles.construirePanneau(categories, {
    intro: messagesRandom.rolesMenu[Math.floor(Math.random() * messagesRandom.rolesMenu.length)],
    nomServeur: guild.name,
    icone: guild.iconURL(),
  });

  const existant = doc.panneauChannelID === salonCible.id && doc.panneauMessageID
    ? await salonCible.messages.fetch(doc.panneauMessageID).catch(() => null)
    : null;
  let message;
  if (existant) {
    message = await existant.edit(panneau);
  } else {
    await supprimerPanneau(guild, doc.panneauChannelID, doc.panneauMessageID);
    message = await salonCible.send(panneau);
  }
  await nettoyerAnciensPanneaux(salonCible, message.id);

  doc.panneauMessageID = message.id;
  doc.panneauChannelID = salonCible.id;
  doc.panneauAJour = true;
  await doc.save();
  return {
    salon: salonCible.name,
    categories: categories.length,
    roles: categories.reduce((total, categorie) => total + categorie.roles.length, 0),
  };
}

async function publierDepuisAdmin(interaction) {
  await interaction.deferUpdate();
  let note;
  try {
    const bilan = await publierPanneau(interaction.guild);
    note = `📤 Panneau publié dans #${bilan.salon} : ${bilan.categories} catégorie(s), ${bilan.roles} rôle(s).`;
  } catch (erreur) {
    if (!(erreur instanceof ErreurSalonRoles)) throw erreur;
    note = `⚠️ ${erreur.message}`;
  }
  return majEcran(interaction, await vueSalonRoles(interaction.guild, note));
}

// Réinitialisation : le panneau, les rôles proposés et le salon sont oubliés. Les membres gardent leurs rôles.
async function reinitialiserSalon(interaction) {
  await interaction.deferUpdate();
  const guild = interaction.guild;
  const doc = await ServerRoleMenu.findOne({ serverID: guild.id });
  if (doc?.panneauMessageID) await supprimerPanneau(guild, doc.panneauChannelID, doc.panneauMessageID);
  await ServerRoleMenu.deleteOne({ serverID: guild.id });
  await ServerConfig.updateOne({ serverID: guild.id }, { roleChannelID: null, roleChannelName: null });
  return majEcran(interaction, await vueSalonRoles(
    guild,
    "✅ Salon des rôles réinitialisé : panneau supprimé, rôles et salon oubliés. Les membres gardent les rôles qu'ils ont déjà.",
  ));
}

module.exports = { gererSalonRoles, vueSalonRoles };
