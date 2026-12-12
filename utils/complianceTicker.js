const { journaliserErreur } = require("./erreurs");
const { EmbedBuilder } = require("discord.js");
const ComplianceQueue  = require("../models/complianceQueue");
const ServerConfig     = require("../models/serverConfig");
const ServerRoleMenu   = require("../models/serverRoleMenu");
const { enGras } = require("./typographie");
const { SERVEUR_TBM_ID } = require("./serveurs");
const { journalActif } = require("./journal");

const gameRoleCache = new Map();
const GAME_ROLE_CACHE_TTL_MS = 15 * 60 * 1000;

const GAME_ROLE_NAMES_FALLBACK = [
  "Apex Legends", "Rocket League", "Palworld", "Minecraft",
  "Call of Duty", "New World", "Discord JS"
];

function stripInvisible(s) {
  return String(s || "")
    .replace(/[\u200B-\u200F\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
function sameName(a, b) { return stripInvisible(a) === stripInvisible(b); }
async function getGameRoleIDs(serverID) {
  const cached = gameRoleCache.get(serverID);
  const now = Date.now();
  if (cached && cached.exp > now) return cached.ids;

  const doc = await ServerRoleMenu.findOne({ serverID }).lean().catch(() => null);
  const ids = new Set();
  if (doc?.menus?.length) {
    for (const menu of doc.menus) {
      if (!Array.isArray(menu.roles)) continue;
      for (const r of menu.roles) {
        if (r?.roleId) ids.add(r.roleId);
      }
    }
  }

  gameRoleCache.set(serverID, { ids, exp: now + GAME_ROLE_CACHE_TTL_MS });
  return ids;
}
function hasCompliantRoles(member, cfg, gameRoleIDs) {
  const reglementOk = cfg.roleReglementID
    ? member.roles.cache.has(cfg.roleReglementID)
    : (cfg.roleReglementName
        ? member.roles.cache.some(r => sameName(r.name, cfg.roleReglementName))
        : false);

  let gameOk = false;
  if (gameRoleIDs?.size) {
    gameOk = [...gameRoleIDs].some(id => member.roles.cache.has(id));
  } else {
    gameOk = GAME_ROLE_NAMES_FALLBACK.some(name =>
      member.roles.cache.some(r => sameName(r.name, name))
    );
  }

  return { ok: reglementOk && gameOk, reglementOk, gameOk };
}
async function sendKickLog(guild, member, sc, doc, state) {
  const logChannel = sc?.logChannelID
    ? guild.channels.cache.get(sc.logChannelID)
    : null;
  if (!logChannel || !journalActif(sc, "conformite")) return;

  const missing = [];
  if (!state.reglementOk) missing.push("📜 Règlement");
  if (!state.gameOk)      missing.push("🎮 Rôle de jeu");

  const formatTs = (d) =>
    d ? `<t:${Math.floor(new Date(d).getTime() / 1000)}:f>` : "—";

  const embed = new EmbedBuilder()
    .setColor(0xE74C3C)
    .setAuthor({
      name: `${member.user.tag}`,
      iconURL: member.user.displayAvatarURL({ dynamic: true })
    })
    .setTitle("🚫 Expulsion automatique")
    .setDescription(
      [
        `**Membre concerné**`,
        `<@${member.id}> \`${member.id}\``,
        ``,
        `**Motif**`,
        `Non conformité après délai imparti.`,
      ].join("\n")
    )
    .addFields(
      {
        name: "❌ Éléments manquants",
        value: missing.length ? missing.join("\n") : "—",
        inline: false
      },
      {
        name: "📅 Arrivée",
        value: formatTs(doc?.joinedAt),
        inline: true
      },
      {
        name: "⏰ Rappel envoyé",
        value: formatTs(doc?.remindAt),
        inline: true
      },
      {
        name: "⌛ Échéance",
        value: formatTs(doc?.deadlineAt),
        inline: true
      }
    )
    .setFooter({
      text: "Système de conformité automatique"
    })
    .setTimestamp();

  await logChannel.send({ embeds: [embed] }).catch(journaliserErreur("conformité : message dans le salon de journal"));
}
async function processOne(bot, doc) {
  const guild = bot.guilds.cache.get(doc.serverID);
  if (!guild || guild.id !== SERVEUR_TBM_ID) {
    await ComplianceQueue.deleteOne({ _id: doc._id });
    return;
  }

  let member = guild.members.cache.get(doc.userID);
  if (!member) {
    try { member = await guild.members.fetch(doc.userID); }
    catch { await ComplianceQueue.deleteOne({ _id: doc._id }); return; }
  }

  const sc = await ServerConfig.findOne({ serverID: guild.id }).lean();
  if (!sc) { await ComplianceQueue.deleteOne({ _id: doc._id }); return; }

  const gameIDs = await getGameRoleIDs(guild.id);
  const state = hasCompliantRoles(member, sc, gameIDs);

  if (state.ok) { await ComplianceQueue.deleteOne({ _id: doc._id }); return; }

  const now = Date.now();

  if (!doc.reminded && doc.remindAt && now >= new Date(doc.remindAt).getTime()) {
    try {
      const echeance = doc.deadlineAt ? Math.floor(new Date(doc.deadlineAt).getTime() / 1000) : null;
      const ligne = (ok, texte) => `◟ ${ok ? "✅" : "❌"} ${texte}`;
      await member.send(
        `🫡丨${enGras("Salut, recrue ! Bienvenue au quartier général.")}\n` +
        "𝐀vant d'accéder aux salons, il reste deux petites formalités :\n" +
        ligne(state.reglementOk, `Accepter le **règlement**${sc.reglementChannelID ? ` : <#${sc.reglementChannelID}>` : ""}`) + "\n" +
        ligne(state.gameOk, `Choisir au moins **un** rôle de jeu${sc.roleChannelID ? ` : <#${sc.roleChannelID}>` : ""}`) + "\n" +
        (echeance ? `\n⏳丨Tu as jusqu'à <t:${echeance}:f> (<t:${echeance}:R>) pour régulariser ta situation.\n` : "\n") +
        "𝐏assé ce délai, l'escadron te retirera du serveur. Pas de panique : tu pourras revenir avec une invitation.\n\n" +
        "𝐌erci pour ton engagement, et à très vite au quartier ! 🎖️"
      ).catch(journaliserErreur("conformité : message privé de rappel"));
    } catch {}
    await ComplianceQueue.updateOne({ _id: doc._id }, { $set: { reminded: true } });
  }

  if (doc.deadlineAt && now >= new Date(doc.deadlineAt).getTime()) {
    const state2 = hasCompliantRoles(member, sc, gameIDs);
    if (!state2.ok) {
      const missing = [];
      if (!state2.reglementOk) missing.push("règlement non accepté");
      if (!state2.gameOk)      missing.push("aucun rôle de jeu");
      const reason = `Non-conformité à l'échéance de 3 jours : ${missing.join(" et ")}.`;
      try { await member.kick(reason); } catch {}
      await sendKickLog(guild, member, sc, doc, state2);
    }
    await ComplianceQueue.deleteOne({ _id: doc._id });
  }
}
function startComplianceTicker(bot) {
  const TICK_MS = 15 * 60 * 1000;
  const run = async () => {
    const now = Date.now();
    const batch = await ComplianceQueue.find({
      serverID: SERVEUR_TBM_ID,
      $or: [
        { reminded: false, remindAt: { $lte: new Date(now) } },
        { deadlineAt: { $lte: new Date(now) } }
      ]
    }).limit(100).lean();

    if (!batch.length) return;

    for (const doc of batch) {
      await processOne(bot, doc);
      await new Promise(r => setTimeout(r, 500));
    }
  };

  setTimeout(run, 30 * 1000);
  setInterval(run, TICK_MS);
}

module.exports = { startComplianceTicker };
