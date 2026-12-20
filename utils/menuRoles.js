// Rôles des niveaux, dans /setconfig → Rôles.
// Chaque écran remplace le message en cours : une sélection ne fait jamais apparaître de nouveau message.
// Le choix d'un rôle se fait dans un menu de rôles, sans rien écrire dans le salon.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
} = require("discord.js");
const ServerRole = require("../models/serverRole");
const { buildBaseSelectMenuRow } = require("./menuSetconfig");
const { COULEUR_SETCONFIG, ligneStatut, boutonReinitialiser } = require("./ecranSetconfig");

const LEVELS = [1, 2, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50];
const BADGES = { 1: "🥉", 2: "🥈", 3: "🥇", 4: "🏅", 5: "🎖️", 6: "🔰", 7: "💎", 8: "👑", 9: "⚜️", 10: "💠" };
const MAX_ROLES_EN_MASSE = 12;
const TEXTE_PAR_DEFAUT = "🎯丨𝐒électionne un niveau pour lui attribuer un rôle.";
const MESSAGE_ROLE_REFUSE = "🚫丨Certains rôles sont au-dessus de mes permissions ou ne peuvent pas être attribués.";

const libellePrestige = (cle) => {
  const numero = Number.parseInt(cle.replace("prestige", "").replace("Roles", ""), 10);
  return numero === 0 ? "🎓 Niveau Standard" : `${BADGES[numero] ?? "🏆"} Prestige ${numero}`;
};

// Un niveau est enregistré sous la forme [id, nom] ; les formats plus anciens sont lus aussi.
function normalizeValue(val) {
  if (!val) return { id: undefined, name: undefined };
  if (Array.isArray(val)) return { id: val[0], name: val[1] };
  if (typeof val === "string") return { id: val, name: undefined };
  return { id: undefined, name: undefined };
}

function getRoleInfo(guild, rolesPrestige, niveau) {
  const stored = normalizeValue(rolesPrestige.get(String(niveau)));
  const role = stored.id ? guild.roles.cache.get(stored.id) : null;
  return { id: stored.id, storedName: stored.name, role };
}

async function ensurePrestigeMap(server, cle) {
  if (!server[cle] || typeof server[cle].get !== "function") {
    server[cle] = new Map();
    server.markModified(cle);
    await server.save();
  }
  return server[cle];
}

// Charge les rôles d'un prestige : crée le document du serveur s'il manque, complète les noms de rôles absents.
async function chargerPrestige(guild, cle) {
  let server = await ServerRole.findOne({ serverID: guild.id });
  if (!server) {
    server = new ServerRole({ serverID: guild.id, serverName: guild.name });
    await server.save();
  }
  const rolesPrestige = await ensurePrestigeMap(server, cle);

  let complete = false;
  rolesPrestige.forEach((val, key) => {
    const { id, name } = normalizeValue(val);
    if (id && !name) {
      const role = guild.roles.cache.get(id);
      rolesPrestige.set(String(key), [id, role?.name ?? ""]);
      complete = true;
    }
  });
  if (complete) {
    server.markModified(cle);
    await server.save();
  }
  return { server, rolesPrestige };
}

// Menu des prestiges : aucun choix n'est gardé affiché, le menu revient toujours à sa version de base.
function construireRangeePrestiges() {
  const options = Array.from({ length: 11 }, (_, i) => ({
    label: i === 0 ? "🎓丨𝐍iveau 𝐒tandard" : `${BADGES[i] ?? "🏆"}丨𝐏restige ${i}`,
    value: `prestige${i}Roles`,
    description: i === 0 ? "𝐂onfigurer les rôles standard" : `𝐂onfigurer les rôles pour le Prestige ${i}`,
  }));
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("SELECT_PRESTIGE_ROLE")
      .setPlaceholder("丨𝐒électionne un prestige à consulter ou modifier")
      .addOptions(options)
  );
}

// Menu des niveaux : un niveau précis, ou tous les niveaux d'un coup.
function construireMenuNiveaux(guild, cle, rolesPrestige) {
  const options = LEVELS.map((niveau) => {
    const { role, storedName } = getRoleInfo(guild, rolesPrestige, niveau);
    return {
      label: `◟𝐍iveau ${niveau}`,
      value: `LEVEL_${niveau}`,
      description: role ? `𝐀ctuel : ${role.name}` : (storedName ? `𝐀ctuel : ${storedName}` : "Aucun rôle défini."),
    };
  });
  options.push({
    label: "◟𝐓ous les niveaux",
    value: "ADD_BULK",
    description: `Attribuer jusqu'à ${MAX_ROLES_EN_MASSE} rôles d'un coup`,
  });
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`ROLE_MODIFY_SELECT_${cle}`)
      .setPlaceholder("𝐒électionne un niveau à modifier")
      .addOptions(options)
  );
}

function construireEmbedRoles(guild, cle, rolesPrestige) {
  const liste = LEVELS.map((niveau) => {
    const { role, storedName } = getRoleInfo(guild, rolesPrestige, niveau);
    return `𝐍iveau **${niveau}** ◟ ${role ? role.toString() : (storedName ? `*${storedName}*` : "*Aucun rôle défini.*")}`;
  }).join("\n");
  return new EmbedBuilder()
    .setTitle(`🧩丨𝐑ôles pour ${libellePrestige(cle)}`)
    .setDescription(liste)
    .setColor("#88c9f9");
}

// Écran d'un prestige : il remplace le message en cours.
function construireVue(guild, cle, rolesPrestige, contenu = TEXTE_PAR_DEFAUT) {
  return {
    content: contenu,
    embeds: [construireEmbedRoles(guild, cle, rolesPrestige)],
    components: [
      construireRangeePrestiges(),
      construireMenuNiveaux(guild, cle, rolesPrestige),
      buildBaseSelectMenuRow("after"),
    ],
  };
}

// Sélecteur de rôle(s) : il remplace le menu des niveaux, dans le même message.
function construireSelectionRoles(guild, cle, rolesPrestige, cible, contenu) {
  const plusieurs = cible === "BULK";
  const selecteur = new RoleSelectMenuBuilder()
    .setCustomId(`ROLE_PICK_${cle}_${cible}`)
    .setPlaceholder(plusieurs ? "丨𝐒électionne jusqu'à 12 rôles" : `丨𝐒électionne le rôle du niveau ${cible}`)
    .setMinValues(1)
    .setMaxValues(plusieurs ? MAX_ROLES_EN_MASSE : 1);
  const retour = new ButtonBuilder()
    .setCustomId(`ROLE_BACK_${cle}`)
    .setLabel("𝐑etour")
    .setEmoji("↩️")
    .setStyle(ButtonStyle.Secondary);
  return {
    content: contenu,
    embeds: [construireEmbedRoles(guild, cle, rolesPrestige)],
    components: [
      new ActionRowBuilder().addComponents(selecteur),
      new ActionRowBuilder().addComponents(retour),
      buildBaseSelectMenuRow("after"),
    ],
  };
}

// Bouton « Rôles » de /setconfig : le choix du prestige remplace l'écran des rôles.
function ouvrirChoixPrestige(interaction) {
  return interaction.update({
    content: "🎯丨𝐒électionne un prestige pour voir ou modifier ses rôles :",
    embeds: [],
    components: [construireRangeePrestiges(), buildBaseSelectMenuRow("after")],
  });
}

// Menu des prestiges : l'écran du prestige choisi remplace le précédent.
async function afficherPrestige(interaction) {
  const cle = interaction.values[0];
  await interaction.deferUpdate();
  const { rolesPrestige } = await chargerPrestige(interaction.guild, cle);
  return interaction.editReply(construireVue(interaction.guild, cle, rolesPrestige));
}

// Retour à l'écran d'un prestige : bouton « Retour », ou « Modifier les rôles » d'un ancien message.
async function ouvrirVueRoles(interaction) {
  const cle = interaction.customId.replace(/^(MODIFY_|ROLE_BACK_)/, "");
  await interaction.deferUpdate();
  const { rolesPrestige } = await chargerPrestige(interaction.guild, cle);
  return interaction.editReply(construireVue(interaction.guild, cle, rolesPrestige));
}

// Niveau choisi, ou « tous les niveaux » : le sélecteur de rôles remplace le menu des niveaux.
async function choisirNiveauRoles(interaction) {
  const cle = interaction.customId.slice("ROLE_MODIFY_SELECT_".length);
  const choix = interaction.values[0];
  const niveau = /^LEVEL_(\d+)$/.exec(choix ?? "")?.[1];
  const cible = choix === "ADD_BULK" ? "BULK" : niveau;
  if (!cible) return interaction.deferUpdate();

  await interaction.deferUpdate();
  const { rolesPrestige } = await chargerPrestige(interaction.guild, cle);
  const contenu = cible === "BULK"
    ? `📝丨Choisis jusqu'à **${MAX_ROLES_EN_MASSE}** rôles. Ils seront attribués aux niveaux ${LEVELS.join(", ")}, du plus bas au plus haut dans la hiérarchie du serveur.`
    : `📝丨Choisis le rôle du niveau **${cible}** dans le menu ci-dessous.`;
  return interaction.editReply(construireSelectionRoles(interaction.guild, cle, rolesPrestige, cible, contenu));
}

// Rôle(s) choisi(s) : enregistrement, puis retour à l'écran du prestige dans le même message.
async function enregistrerRoleNiveau(interaction) {
  const [, , cle, cible] = interaction.customId.split("_"); // ROLE_PICK_<prestige>_<niveau ou BULK>
  const guild = interaction.guild;
  await interaction.deferUpdate();

  const { server, rolesPrestige } = await chargerPrestige(guild, cle);
  const botMember = await guild.members.fetch(interaction.client.user.id);
  const plafond = botMember.roles.highest.position;
  const roles = interaction.values.map((id) => guild.roles.cache.get(id)).filter(Boolean);
  const refuse = roles.length === 0 || roles.some((role) => role.managed || role.id === guild.id || role.position >= plafond);
  if (refuse) {
    return interaction.editReply(construireSelectionRoles(guild, cle, rolesPrestige, cible, MESSAGE_ROLE_REFUSE));
  }

  let contenu;
  if (cible === "BULK") {
    const ordonnes = [...roles].sort((a, b) => a.position - b.position).slice(0, LEVELS.length);
    ordonnes.forEach((role, i) => rolesPrestige.set(String(LEVELS[i]), [role.id, role.name]));
    contenu = `✅丨Rôles mis à jour pour les niveaux ${LEVELS.slice(0, ordonnes.length).join(", ")} !`;
  } else {
    const [role] = roles;
    rolesPrestige.set(String(cible), [role.id, role.name]);
    contenu = `✅丨Le rôle du niveau **${cible}** a été mis à jour !`;
  }
  server.markModified(cle);
  await server.save();
  return interaction.editReply(construireVue(guild, cle, rolesPrestige, contenu));
}

// Écran « Rôles pour niveaux » de /setconfig, et sa réinitialisation.
// « Réinitialiser » demande confirmation : rien n'est effacé avant « Oui ». Les rôles des membres ne sont jamais retirés.

// Nombre de niveaux qui ont un rôle, tous prestiges confondus. Attend un document lu en « lean » : les Map deviennent des objets.
function compterNiveauxConfigures(doc) {
  if (!doc) return 0;
  return Object.keys(doc)
    .filter((cle) => /^prestige\d+Roles$/.test(cle))
    .reduce((total, cle) => total + Object.values(doc[cle] ?? {}).filter((val) => normalizeValue(val).id).length, 0);
}

async function nombreNiveauxConfigures(guildID) {
  return compterNiveauxConfigures(await ServerRole.findOne({ serverID: guildID }).lean());
}

// Écran de /setconfig. Le contenu est vide, pour effacer le texte d'un autre écran ; une note s'affiche dans l'embed.
function construireEcranRoles(nombre, note = null) {
  const embed = new EmbedBuilder()
    .setTitle("`丨𝐂onfiguration des 𝐑ôles pour niveaux丨`")
    .setDescription(
      [
        ...(note ? [note, ""] : []),
        "🧪丨**𝐋a progression visible, niveau par niveau !**",
        "",
        "- **𝐌ontée en niveau ?** 𝐑ôle automatique 👑",
        "- **𝐏aliers clés ?** 1, 2, 5, 10… 15… jusqu’à 50 !",
        "- **𝐏restige ?** 𝐎ui -> 10, on aime quand ça brille ✨",
        "",
        ligneStatut("📊", "𝐍iveaux configurés", String(nombre)),
        "",
        "◟ 𝐔tilise **Liste** pour voir ou modifier les rôles de chaque prestige",
      ].join("\n")
    )
    .setThumbnail("https://i.postimg.cc/XqTYxb8N/dddqq.png")
    .setColor(COULEUR_SETCONFIG);

  return {
    content: "",
    embeds: [embed],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("ROLE_LISTE").setEmoji("📅").setLabel("𝐋iste").setStyle(ButtonStyle.Secondary),
        boutonReinitialiser("ROLES_DESAC", nombre === 0),
      ),
      buildBaseSelectMenuRow("after"),
    ],
  };
}

// Demande de confirmation : elle dit ce qui sera oublié, et ce qui ne bouge pas.
function construireConfirmationRoles(nombre) {
  const embed = new EmbedBuilder()
    .setTitle("`丨𝐂onfiguration des 𝐑ôles pour niveaux丨`")
    .setDescription(
      [
        "⚠️丨**𝐑éinitialiser les rôles pour niveaux ?**",
        "",
        `- **𝐂e qui est oublié ?** 𝐋es rôles de \`${nombre}\` ${nombre > 1 ? "niveaux" : "niveau"}, tous prestiges confondus 🗑️`,
        "- **𝐋es membres ?** 𝐈ls gardent les rôles qu’ils ont déjà 🛡️",
      ].join("\n")
    )
    .setColor(COULEUR_SETCONFIG);

  return {
    content: "",
    embeds: [embed],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("ROLES_DESAC_OUI").setEmoji("❌").setLabel("𝐎ui, réinitialiser").setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId("ROLES_ANNULER").setLabel("𝐀nnuler").setStyle(ButtonStyle.Secondary),
      ),
      buildBaseSelectMenuRow("after"),
    ],
  };
}

// « Réinitialiser » : sans niveau, on le dit ; sinon on demande confirmation.
async function demanderReinitialisationRoles(interaction) {
  const nombre = await nombreNiveauxConfigures(interaction.guild.id);
  if (nombre === 0) return interaction.update(construireEcranRoles(0, "ℹ️丨Aucun rôle pour niveaux à réinitialiser."));
  return interaction.update(construireConfirmationRoles(nombre));
}

// « Oui » : les niveaux de tous les prestiges sont oubliés. Les membres gardent leurs rôles.
async function reinitialiserRolesNiveaux(interaction) {
  await interaction.deferUpdate();
  await ServerRole.deleteOne({ serverID: interaction.guild.id });
  return interaction.editReply(construireEcranRoles(0, "✅丨Les rôles pour niveaux sont réinitialisés. Les membres gardent ceux qu’ils ont déjà."));
}

// « Annuler » : retour à l'écran, sans rien effacer.
async function revenirEcranRoles(interaction) {
  return interaction.update(construireEcranRoles(await nombreNiveauxConfigures(interaction.guild.id)));
}

module.exports = {
  LEVELS,
  libellePrestige,
  chargerPrestige,
  construireVue,
  construireSelectionRoles,
  ouvrirChoixPrestige,
  afficherPrestige,
  ouvrirVueRoles,
  choisirNiveauRoles,
  enregistrerRoleNiveau,
  compterNiveauxConfigures,
  nombreNiveauxConfigures,
  construireEcranRoles,
  construireConfirmationRoles,
  demanderReinitialisationRoles,
  reinitialiserRolesNiveaux,
  revenirEcranRoles,
};
