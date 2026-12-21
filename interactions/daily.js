// Daily : bonus quotidien, récupération des jours manqués (carrière ou Falconix), panneau et réglages /setconfig.
// Le dispatch reste dans Events/interactionCreate.js : ce module ne contient que les actions.
const { journaliserErreur } = require("../utils/erreurs");
const { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, EmbedBuilder, ButtonStyle, MessageFlags, ModalBuilder, PermissionsBitField, TextInputBuilder, TextInputStyle } = require("discord.js");
const User = require("../models/experience");
const levelUp = require("../models/levelUp");
const { blocPrestige, etatDepuisCarriere, carriereDerivee } = require("../utils/niveaux");
const { synchroniserRolesNiveau, texteRoleNiveau, texteRolesRetires } = require("../utils/rolesNiveaux");
const { appliquerVariationSolde, enregistrerDescente } = require("../utils/pertesXp");
const ServerConfig = require("../models/serverConfig");
const { COULEUR_SETCONFIG, estDefini, ligneStatut, boutonSalon, boutonEnvoyer, boutonReinitialiser } = require("../utils/ecranSetconfig");
const messagesRandom = require("../models/messageRandom");
const { createCanvas } = require("@napi-rs/canvas");
const { chargerImageDistante, DUREE_AVATAR_MS } = require("../utils/imagesDistantes");
const { menuSalon } = require("../utils/saisies");
const { journalActif } = require("../utils/journal");
const { buildBaseSelectMenuRow } = require("../utils/menuSetconfig");
const { lireReglagesDailyFalconix, tirerBonusFalconix, lireTauxDaily, ecrireTaux, formaterTaux } = require("../utils/dailyFalconix");
const { falconixActifPour, falconixActifServeur } = require("../utils/falconixServeur");

async function getLogChannel(interaction, cle) {
  const conf = await ServerConfig.findOne({ serverID: interaction.guild.id });
  if (!conf?.logChannelID || !journalActif(conf, cle)) return null;
  return interaction.client.channels.cache.get(conf.logChannelID)
      || await interaction.client.channels.fetch(conf.logChannelID).catch(() => null);
}

const FALCON_BG_URL = "https://i.postimg.cc/Zn88HV3f/Falcon23.png";
const FLAME_PNG = "https://twemoji.maxcdn.com/v/latest/72x72/1f525.png";
const CHECK_PNG = "https://twemoji.maxcdn.com/v/latest/72x72/2705.png";


function formatFalconix(n, decimals = 3) {
  const num = Number(n) || 0;
  const factor = Math.pow(10, decimals);
  const truncated = Math.trunc(num * factor) / factor;
  return truncated.toString();
}
function formatXP(n) {
  const num = Math.round(Number(n) || 0);
  return num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}
const BASE_COST_PER_DAY = 400;
function softDaysEquivalent(streak) {
  const n = Math.max(0, Number(streak) || 0);
  const first = Math.min(n, 30);
  const rest  = Math.max(0, n - 30);
  return first + Math.sqrt(rest) * 5;
}
function costMultiplier(prestige = 0, level = 0) {
  const p = Math.max(0, Number(prestige) || 0);
  const L = Math.max(0, Number(level) || 0);
  const pfactor = 1 + 0.15 * p;
  const lfactor = 1 + Math.min(L, 50) / 50;
  return pfactor * lfactor;
}
function xpToNextPrestige(prestige = 0) {
  return blocPrestige(Math.max(0, Number(prestige) || 0));
}
function costFromStreakMiss(streak, prestige = 0, level = 0) {
  const base = BASE_COST_PER_DAY * softDaysEquivalent(streak) * costMultiplier(prestige, level);
  const cap  = 0.35 * xpToNextPrestige(prestige);
  return Math.round(Math.min(base, cap));
}
function malusFromStreakMiss(n, prestige = 0, level = 0) {
  const m = Math.max(0, Number(n) || 0);
  // Malus de base : 10% du XP daily de base, scalé avec prestige/niveau
  const baseDaily = 200;
  const multiplier = costMultiplier(prestige, level); // même multiplicateur que le coût
  const baseRate = m < 7 ? 0.10 : 0.15; // 10% ou 15% du daily selon la gravité
  return Math.round(baseDaily * baseRate * multiplier);
}

function malusDaysFromStreakMiss(n) {
  const m = Math.max(0, Number(n) || 0);
  return Math.max(1, Math.floor(m / 7));
}
// Malus d'une récupération. Le malus encore en cours est additionné au nouveau, pas remplacé : le total d'XP dû est gardé,
// réparti sur la durée restante plus la nouvelle, avec un montant par Daily arrondi au supérieur.
function malusApresRecuperation(user, streakMiss) {
  const nouveauMalus = malusFromStreakMiss(streakMiss, user.prestige, user.level);
  const nouvelleDuree = malusDaysFromStreakMiss(streakMiss);
  const dureeRestante = Math.max(0, Number(user.malusDuration) || 0);
  if (dureeRestante === 0) return { malusDaily: nouveauMalus, malusDuration: nouvelleDuree };
  const montantRestant = Math.max(0, Number(user.malusDaily) || 0);
  const duree = dureeRestante + nouvelleDuree;
  const total = montantRestant * dureeRestante + nouveauMalus * nouvelleDuree;
  return { malusDaily: Math.ceil(total / duree), malusDuration: duree };
}
function rrPath(ctx, x, y, w, h, r = 0) {
  const rr = Math.max(0, Math.min(r, Math.min(w, h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
function computeFlameSizeForValue(ctx, rawNum, {
  base = 36, step = 3, min = 45, max = 70, ratio = 0.70, fontScale = 0.38,
} = {}) {
  const num = Math.max(0, Number(rawNum) || 0);
  const label = num.toLocaleString("fr-FR");
  const digits = String(Math.floor(num)).length;

  let size = Math.min(max, Math.max(min, base + step * Math.max(0, digits - 1)));
  let fontSize = Math.round(size * fontScale);
  const fits = () => ctx.measureText(label).width <= size * ratio;

  ctx.font = `800 ${fontSize}px FalconMath, Inter, Segoe UI, Arial, sans-serif`;
  while (!fits() && size < max) {
    size += 2;
    fontSize = Math.round(size * fontScale);
    ctx.font = `800 ${fontSize}px FalconMath, Inter, Segoe UI, Arial, sans-serif`;
  }
  while (!fits() && fontSize > 9) {
    fontSize -= 1;
    ctx.font = `800 ${fontSize}px FalconMath, Inter, Segoe UI, Arial, sans-serif`;
  }
  return { size, fontSize, label };
}
// Couleur du rôle le plus haut du membre (carte de récupération), blanc par défaut.
function couleurRoleDuMembre(member) {
  return member?.roles?.cache
    ?.filter(r => r.color !== 0 && !r.managed)
    ?.sort((a, b) => b.position - a.position)
    ?.first()?.hexColor || "#ffffffff";
}

async function renderDailyRecoveryCardRankStyle({
  avatarURL,
  username,
  prestige,
  level,
  roleColor,
  streak,
  costCareer,
  balanceCareer,
  balanceFalconix,
  falconixActif = true,
  preview,
  title = "Conséquences du rattrapage",
  showCheck = false,
  costFalconix = 0,
}) {
  const W = 920;
  const H = 260;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#0c0f14");
  bg.addColorStop(1, "#141a23");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  rrPath(ctx, 14, 14, W - 28, H - 28, 22);
  ctx.fillStyle = "#1c2330";
  ctx.fill();

  try {
    const falcon = await chargerImageDistante(FALCON_BG_URL);
    const fw = Math.min(W * 0.55, falcon.width);
    const fh = fw * (falcon.height / falcon.width);

    ctx.save();
    rrPath(ctx, 14, 14, W - 28, H - 28, 22);
    ctx.clip();
    ctx.globalAlpha = 0.12;
    ctx.drawImage(falcon, W - fw - 40, (H - fh) / 2, fw, fh);
    ctx.globalAlpha = 1;
    ctx.restore();
  } catch {}

  const AVA = 56;
  const ax = 36;
  const ay = 30;

  try {
    const avatar = await chargerImageDistante(avatarURL, { dureeMs: DUREE_AVATAR_MS });
    ctx.save();
    ctx.beginPath();
    ctx.arc(ax + AVA / 2, ay + AVA / 2, AVA / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(avatar, ax, ay, AVA, AVA);
    ctx.restore();

    ctx.lineWidth = 3;
    ctx.strokeStyle = roleColor;
    ctx.beginPath();
    ctx.arc(ax + AVA / 2, ay + AVA / 2, AVA / 2 + 1.5, 0, Math.PI * 2);
    ctx.stroke();
  } catch {}

  const textX = ax + AVA + 18;

  ctx.fillStyle = "#ffffff";
  ctx.font = "800 22px FalconMath, Inter, Arial";
  ctx.fillText(username, textX, ay + 24);

  ctx.font = "500 15px FalconMath, Inter, Arial";
  ctx.fillStyle = "#c9d2e3";
  ctx.fillText(
    prestige > 0 ? `Prestige ${prestige} • Niveau ${level}` : `Niveau ${level}`,
    textX,
    ay + 44
  );

  // Flamme + streak (inchangé)
  const { size: flameSize, fontSize, label } =
    computeFlameSizeForValue(ctx, streak, {
      base: 36, step: 4, min: 48, max: 74, ratio: 0.72, fontScale: 0.4,
    });

  const fx = W - 36 - flameSize;
  const fy = 26;

  try {
    const flame = await chargerImageDistante(FLAME_PNG);
    ctx.drawImage(flame, fx, fy, flameSize, flameSize);
  } catch {}

  const cx = fx + flameSize / 2;
  const cy = fy + flameSize * 0.65;

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `800 ${fontSize}px FalconMath, Inter, Arial`;
  ctx.lineWidth = Math.max(2, fontSize / 7);
  ctx.strokeStyle = "rgba(0,0,0,0.75)";
  ctx.strokeText(label, cx, cy);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(label, cx, cy);

  ctx.textAlign = "left";
  ctx.font = "500 14px FalconMath";
  ctx.fillStyle = "#c9d2e3";
  ctx.fillText("Série perdue", fx - 6, fy + flameSize + 18);

  const midY = 120;

  // --- Titre avec icône check en image (fix du carré) ---
  let titleX = 36;
  if (showCheck) {
    const checkSize = 20;
    try {
      const check = await chargerImageDistante(CHECK_PNG);
      ctx.drawImage(check, titleX, midY - checkSize + 4, checkSize, checkSize);
      titleX += checkSize + 8;
    } catch {}
  }

  ctx.font = "600 18px FalconMath";
  ctx.fillStyle = "#ffffff";
  ctx.fillText(title, titleX, midY);

  ctx.fillStyle = "rgba(255,255,255,0.1)";
  ctx.fillRect(36, midY + 8, W - 72, 1);

  const statY = midY + 36;

  function stat(label, value, x) {
    ctx.font = "500 14px FalconMath";
    ctx.fillStyle = "#9aa4b2";
    ctx.fillText(label, x, statY);

    ctx.font = "700 18px FalconMath";
    ctx.fillStyle = "#ffffff";
    ctx.fillText(value, x, statY + 22);
  }

  // --- Coût : XP ou Falconix selon le mode de paiement ---
  if (costFalconix > 0) {
    stat("Coût", `-${costFalconix} Falconix`, 36);
  } else {
    stat("Coût XP", `-${formatXP(costCareer)} XP`, 36);
  }
  stat("XP disponible", formatXP(balanceCareer), 260);
  if (falconixActif) stat("Falconix", formatFalconix(balanceFalconix), 520);

  if (preview) {
    ctx.font = "600 16px FalconMath";
    ctx.fillStyle = "#F5C243";
    ctx.fillText(
      `Après paiement → Prestige ${preview.prestige} • Niveau ${preview.level}`,
      36,
      H - 42
    );
  }

  return canvas.toBuffer("image/png");
}

// Malus supérieur au gain du jour : la différence sort du solde. Niveau et prestige sont recalculés, avec le rôle de niveau et le
// journal « Descente de niveau ». `reclame` reçoit le nouvel état. Renvoie le texte de la descente, ou null si rien n'a baissé.
async function retirerMalusDuSolde(interaction, reclame, variation, { malus, gain }) {
  const resultat = await appliquerVariationSolde(interaction.guild.id, interaction.user.id, variation);
  if (!resultat) throw new Error("solde non mis à jour après plusieurs essais");
  const { avant, apres } = resultat;
  reclame.prestige = apres.prestige;
  reclame.level = apres.level;
  reclame.xp = apres.xp;
  const enregistre = await enregistrerDescente(interaction.guild, interaction.member, {
    serverID: interaction.guild.id,
    avant,
    apres,
    detail: `Malus du Daily : \`${formatXP(malus)}\` XP, pour un gain de \`${formatXP(gain)}\` XP`,
    auteur: interaction.user,
  });
  if (!enregistre.descente) return null;
  // Le prestige et le niveau sont tous deux dits s'ils ont changé : le niveau peut remonter quand le prestige baisse.
  const morceaux = [];
  if (apres.prestige !== avant.prestige) morceaux.push(`Prestige \`${avant.prestige}\` → \`${apres.prestige}\``);
  if (apres.level !== avant.level) morceaux.push(`Niveau \`${avant.level}\` → \`${apres.level}\``);
  return morceaux.join(" · ");
}

async function reclamerDailyXP(interaction, bot) {
  const user = await User.findOne({
    serverID: interaction.guild.id,
    userID: interaction.user.id,
  });

  if (!user) {
    return interaction.reply({
      content:
        "𝐀vant de vouloir récupérer ton bonus, ne veux-tu pas d'abord faire un peu connaissance avec tes nouveaux camarades ?",
      flags: MessageFlags.Ephemeral,
    });
  }

  const now = new Date();
  const lastClaim = user.lastDaily;
  const msIn47Hours = 47 * 60 * 60 * 1000;
  const msIn23Hours = 23 * 60 * 60 * 1000;
  const daysInWeek = 7;

  let resetConsecutiveDaily = false;
  let lostBefore = 0;

  if (lastClaim && now.getTime() - lastClaim.getTime() < msIn47Hours) {
    const timeSinceLastClaim = now.getTime() - lastClaim.getTime();
    if (timeSinceLastClaim < msIn23Hours) {
      const timeRemaining = msIn23Hours - timeSinceLastClaim;
      const hoursRemaining = Math.floor(timeRemaining / (60 * 60 * 1000));
      const minutesRemaining = Math.floor(
        (timeRemaining % (60 * 60 * 1000)) / (60 * 1000)
      );
      const secondsRemaining = Math.floor(
        (timeRemaining % (60 * 1000)) / 1000
      );

      let timeRemainingMessage = "";
      if (hoursRemaining > 0) {
        timeRemainingMessage += `\`${hoursRemaining} heure${hoursRemaining > 1 ? "s" : ""}\`, `;
        timeRemainingMessage += `\`${minutesRemaining.toString().padStart(2, "0")} minute${minutesRemaining > 1 ? "s" : ""}\` et `;
      } else if (minutesRemaining > 0) {
        timeRemainingMessage += `\`${minutesRemaining.toString().padStart(2, "0")} minute${minutesRemaining > 1 ? "s" : ""}\` et `;
      }
      timeRemainingMessage += `\`${secondsRemaining.toString().padStart(2, "0")} seconde${secondsRemaining > 1 ? "s" : ""}\``;

      // Formulation tirée au hasard (models/messageRandom.js), avec la durée restante à la place de <TEMPS>.
      const messageAttente = messagesRandom.DailyAttente[Math.floor(Math.random() * messagesRandom.DailyAttente.length)];
      return interaction.reply({
        content: messageAttente.replace("<TEMPS>", timeRemainingMessage),
        flags: MessageFlags.Ephemeral,
      });
    }

    user.consecutiveDaily += 1;
  } else {
    lostBefore = user.consecutiveDaily || 0;
    user.lostConsecutiveDaily = lostBefore;
    resetConsecutiveDaily = true;
    user.consecutiveDaily = 1;
  }

  if (user.consecutiveDaily > user.maxDaily) {
    user.maxDaily = user.consecutiveDaily;
  }

  const SPECIAL_DAILY_STREAK = 50;
  const selectedMessage = messagesRandom.DailyStreak[
    Math.floor(Math.random() * messagesRandom.DailyStreak.length)
  ]
    .replace("<USER_NAME>", interaction.user.username)
    .replace("<STREAK>", user.consecutiveDaily);

  if (user.consecutiveDaily % SPECIAL_DAILY_STREAK === 0) {
    const specialChannel = interaction.guild.channels.cache.get("717144491525406791");
    if (specialChannel) {
      specialChannel
        .send(selectedMessage)
        .then((message) => {
          const reactions = ["🇱", "🇴", "🇸", "🇪", "🇷"];
          reactions.forEach((reaction) => message.react(reaction));
        })
        .catch(console.error);
    }
  }

  // ✅ AJOUT : Annonce publique en cas de grosse perte de série (≥10 jours)
  const BIG_LOSS_THRESHOLD = 10;
  if (resetConsecutiveDaily && lostBefore >= BIG_LOSS_THRESHOLD) {
    const lossChannel = interaction.guild.channels.cache.get("717144491525406791");
    if (lossChannel) {
      const lossEmbed = new EmbedBuilder()
        .setColor("Red")
        .setAuthor({
          name: interaction.user.username,
          iconURL: interaction.user.displayAvatarURL({ dynamic: true }),
        })
        .setTitle("💀丨Grosse perte de série !")
        .setDescription(
          `**${interaction.user.username}** vient de perdre une série de \`${lostBefore}\` jours de 𝐃aily... 😱\n𝐔ne minute de silence pour cette flamme. 🕯️`
        )
        .setTimestamp();
      lossChannel.send({ embeds: [lossEmbed] }).catch(journaliserErreur("daily : message de série perdue"));
    }
  }

  // Calcul du gain XP + malus
  const baseXP = 200;
  const weeksConsecutive = Math.floor(user.consecutiveDaily / daysInWeek);
  const bonusXP = baseXP * 0.02 * weeksConsecutive;
  const gainDuJour = baseXP + bonusXP;

  // Malus : retiré en entier à chaque Daily pendant sa durée. Ce qui dépasse le gain du jour sort du solde (variationXP
  // négative) : le niveau, et même le prestige, peuvent alors baisser, après la réclamation.
  let malusAppliquee = 0;
  if (user.malusDuration > 0) {
    malusAppliquee = Number(user.malusDaily) || 0;
    user.malusDuration -= 1;
    if (user.malusDuration === 0) user.malusDaily = 0;
  }
  const variationXP = gainDuJour - malusAppliquee;
  // XP que la réclamation ajoute au solde. Le reste négatif, s'il y en a un, est retiré juste après la réclamation.
  const totalXP = Math.max(0, variationXP);

  // Bonus Falconix : activation et taux réglés dans /setconfig. Lu avant la réclamation : si la lecture échoue, rien n'est versé.
  const serverInfo = await ServerConfig.findOne({ serverID: interaction.guild.id });
  // Falconix coupés sur le serveur : aucun tirage, donc aucun bonus.
  const { gagne: gotBonusFalconix, montant: falconixGiftAmount } = falconixActifPour(serverInfo)
    ? tirerBonusFalconix(lireReglagesDailyFalconix(serverInfo))
    : { gagne: false, montant: 0 };

  // Écriture atomique : le bonus n'est versé que si le dernier bonus est toujours celui lu au début. Deux clics rapprochés
  // ne sont donc comptés qu'une fois, et l'XP gagnée par un message pendant la réclamation n'est pas écrasée.
  const miseAJour = {
    lastDaily: now,
    consecutiveDaily: user.consecutiveDaily,
    maxDaily: user.maxDaily,
    malusDaily: user.malusDaily,
    malusDuration: user.malusDuration,
  };
  // Série qui continue : le Daily manqué n'est plus récupérable, sinon la récupération écraserait la série en cours.
  miseAJour.lostConsecutiveDaily = resetConsecutiveDaily ? lostBefore : 0;
  // careerXP est un miroir de l'XP gagnée : le solde réel est celui de carriereDerivee, qui ne le lit pas.
  const incrementations = { xp: totalXP, careerXP: totalXP };
  if (gotBonusFalconix) incrementations.falconix = falconixGiftAmount;

  const reclame = await User.findOneAndUpdate(
    { serverID: interaction.guild.id, userID: interaction.user.id, lastDaily: lastClaim ?? null },
    { $set: miseAJour, $inc: incrementations },
    { returnDocument: 'after' }
  );
  if (!reclame) {
    return interaction.reply({
      content: "丨𝐓on bonus vient d'être récupéré à l'instant.",
      flags: MessageFlags.Ephemeral,
    });
  }

  // Malus supérieur au gain : la différence sort du solde, après la réclamation. Le niveau et le prestige suivent.
  let texteDescenteDaily = null;
  if (variationXP < 0) {
    texteDescenteDaily = await retirerMalusDuSolde(interaction, reclame, variationXP, { malus: malusAppliquee, gain: gainDuJour })
      .catch(journaliserErreur("daily : malus supérieur au gain"));
  }

  levelUp(interaction, reclame, reclame.xp, { gainAtomique: true }).catch(journaliserErreur("daily : montée de niveau après réclamation"));

  // ====== Embed + texte ======
  let messageText = "";
  let footerText = "";

  if (lastClaim == null) {
    messageText = `✨丨𝐁onus quotidien activé ! Tu gagnes \`+${totalXP} 𝐗P\` 🎉`;
  } else if (resetConsecutiveDaily && lostBefore >= 2) {
    messageText =
      `🎁丨𝐁onus récupéré ! Tu gagnes \`+${totalXP} 𝐗P\` 🧩\n` +
      `𝐌ais tu as __perdu__ ta série de flammes.. 🧯`;
    footerText = `🔥 𝐀ncienne série : ${lostBefore} jour${lostBefore > 1 ? "s" : ""}`;
  } else if (user.consecutiveDaily === 1 && !resetConsecutiveDaily) {
    messageText = `🎉丨𝐁onus quotidien du jour : \`+${totalXP} 𝐗P\` 🧩`;
  } else {
    messageText =
      `丨𝐁onus récupéré ! 𝐓u gagnes \`+${totalXP} 𝐗P\` 🧩\n` +
      `𝐒érie actuelle : \`${user.consecutiveDaily}\` jour${user.consecutiveDaily > 1 ? "s" : ""} 🔥`;
    footerText = `🏆 𝐑ecord : ${user.maxDaily} jour${user.maxDaily > 1 ? "s" : ""}`;
  }

  if (variationXP < 0) {
    messageText = `🩹丨𝐋e malus dépasse ton bonus : tu perds \`${formatXP(-variationXP)} XP\` 📉`;
  }

  const dailyEmbed = new EmbedBuilder()
    .setColor("Gold")
    .setTitle(messageText)
    .setAuthor({
      name: interaction.user.username,
      iconURL: interaction.user.displayAvatarURL({ dynamic: true }),
    })
    .setTimestamp();

  if (footerText) dailyEmbed.setFooter({ text: footerText });

  if (malusAppliquee > 0) {
    const restant = user.malusDuration;
    dailyEmbed.addFields({
      name: "🩹 Malus",
      value: `\`-${formatXP(malusAppliquee)} XP\` sur ce Daily · ${restant > 0 ? `encore \`${restant}\` jour${restant > 1 ? "s" : ""}` : "dernier jour du malus"}`,
    });
  }

  if (gotBonusFalconix) {
    dailyEmbed.addFields({
      name: "🪙 Bonus surprise !",
      value: `Tu as gagné \`${falconixGiftAmount.toFixed(3)} Falconix\` en plus de ton Daily ! 🎉`,
    });
  }

  const components = [];
  if (resetConsecutiveDaily && lastClaim != null && lostBefore >= 2) {
    const recoverRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("RECUPDAILY_BUTTON")
        .setEmoji("💨")
        .setLabel("丨𝐑attraper mon 𝐃aily")
        .setStyle(ButtonStyle.Primary)
    );
    components.push(recoverRow);
  }

  await interaction.reply({
    content: texteDescenteDaily ? `📉丨𝐓u redescends : ${texteDescenteDaily}.` : undefined,
    embeds: [dailyEmbed],
    components,
    flags: MessageFlags.Ephemeral,
  });

  // 📋 LOG DAILY
  if (serverInfo && serverInfo.logChannelID && journalActif(serverInfo, "daily")) {
    const XPLOG = new EmbedBuilder()
      .setColor("Orange")
      .setAuthor({
        name: interaction.user.username,
        iconURL: interaction.user.displayAvatarURL({ dynamic: true }),
      })
      .setTitle("丨𝐕ient de récupérer son bonus quotidien. 💸")
      .setTimestamp();

    let footerLine = "";
    if (resetConsecutiveDaily && lastClaim && lostBefore >= 2) {
      footerLine = `⚠️ 𝐏𝐄𝐑𝐓𝐄 𝐃𝐄 𝐒𝐄𝐑𝐈𝐄 ◟ 𝐀ncienne série : ${lostBefore} jour${lostBefore > 1 ? "s" : ""}`;
    } else {
      footerLine = `🔥 𝐒érie actuelle : ${user.consecutiveDaily} jour${user.consecutiveDaily > 1 ? "s" : ""}`;
    }

    if (gotBonusFalconix) {
      footerLine += ` 丨 +${falconixGiftAmount.toFixed(3)} 𝐅alconix`;
    }
    if (malusAppliquee > 0) footerLine += ` 丨 🩹 -${formatXP(malusAppliquee)} XP`;
    if (texteDescenteDaily) footerLine += " 丨 ⬇️ descente de niveau";

    XPLOG.setFooter({ text: footerLine });

    const logChannel = bot.channels.cache.get(serverInfo.logChannelID);
    if (logChannel) logChannel.send({ embeds: [XPLOG] }).catch(journaliserErreur("daily : journal XP"));
  }
}

async function ouvrirRecuperationDaily(interaction) {
  const highestRoleColor = couleurRoleDuMembre(interaction.member);
  const user = await User.findOne({ serverID: interaction.guild.id, userID: interaction.user.id });
  if (!user) return interaction.reply({ content: "Utilisateur introuvable.", flags: MessageFlags.Ephemeral });

  const streakMiss = Number(user.lostConsecutiveDaily) || 0;
  if (streakMiss <= 0) return interaction.reply({ content: "𝐓u n'as aucun Daily manqué à récupérer.", flags: MessageFlags.Ephemeral });

  const costXP = costFromStreakMiss(streakMiss, user.prestige, user.level);
  const currentCareer = carriereDerivee(user);
  const canPayCareer  = currentCareer >= costXP;
  // Un jeton de rattrapage (boutique) remplace le paiement en Falconix. Falconix coupés sur le serveur : seul le jeton reste utilisable.
  const jetons = Number(user.jetonsRattrapage) || 0;
  const falconixActif = await falconixActifServeur(interaction.guild.id);
  const canPayFalconix = jetons >= 1 || (falconixActif && (Number(user.falconix) || 0) >= 1);
  const preview       = canPayCareer ? etatDepuisCarriere(currentCareer - costXP) : null;

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("CONFIRM_RECUPDAILY_CAREER").setLabel(`Payer ${costXP.toLocaleString("fr-FR")} XP`).setStyle(ButtonStyle.Primary).setDisabled(!canPayCareer),
    new ButtonBuilder().setCustomId("CONFIRM_RECUPDAILY_FALCONIX").setLabel(jetons >= 1 ? "Utiliser un jeton" : "Payer 1 Falconix").setStyle(ButtonStyle.Secondary).setDisabled(!canPayFalconix),
    new ButtonBuilder().setCustomId("CANCEL_RECUPDAILY_BUTTON").setLabel("Annuler").setStyle(ButtonStyle.Danger),
  );

  // Le malus qui suivra le paiement est affiché avant de payer.
  const malusPrevu = malusApresRecuperation(user, streakMiss);

  // Répond vite -> defer + edit (téléchargement images)
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const buffer = await renderDailyRecoveryCardRankStyle({
    avatarURL: interaction.user.displayAvatarURL({
      extension: "png",
      size: 128,
      forceStatic: true
    }),
    username: interaction.user.username,
    prestige: user.prestige,
    level: user.level,
    roleColor: highestRoleColor,
    streak: streakMiss,
    costCareer: costXP,
    balanceCareer: currentCareer,
    balanceFalconix: Number(user.falconix) || 0,
    falconixActif,
    preview
  });

  const file = new AttachmentBuilder(buffer, { name: "recupdaily.png" });
  const texteMalus = `Malus après récupération : \`${malusPrevu.malusDaily.toLocaleString("fr-FR")} XP\` retirés à chaque Daily, pendant \`${malusPrevu.malusDuration}\` jour${malusPrevu.malusDuration > 1 ? "s" : ""}.`;
  return interaction.editReply({ content: texteMalus, files: [file], components: [row] });
}

// Message d'une écriture refusée : la récupération est déjà faite, ou le solde a bougé pendant la demande.
async function messageEchecRecuperation(interaction) {
  const actuelle = await User.findOne({ serverID: interaction.guild.id, userID: interaction.user.id });
  if (!actuelle || (Number(actuelle.lostConsecutiveDaily) || 0) <= 0) return "𝐓on Daily a déjà été récupéré.";
  return "丨𝐓on solde vient de changer à l'instant : relance la récupération pour voir le montant à jour.";
}

// Ce qui change dans le statut de la récupération, pour le journal et la réponse. « Non » si rien n'a baissé.
function texteDescente(avant, apres) {
  const morceaux = [];
  if (apres.prestige < avant.prestige) morceaux.push(`Prestige \`${avant.prestige}\` → \`${apres.prestige}\``);
  if (apres.level < avant.niveau) morceaux.push(`Niveau \`${avant.niveau}\` → \`${apres.level}\``);
  return morceaux.length ? morceaux.join(" · ") : "Non";
}

async function payerRecuperationCarriere(interaction) {
  const highestRoleColor = couleurRoleDuMembre(interaction.member);
  const user = await User.findOne({ serverID: interaction.guild.id, userID: interaction.user.id });
  if (!user) return interaction.reply({ content: "Utilisateur introuvable.", flags: MessageFlags.Ephemeral });

  const streakMiss = Number(user.lostConsecutiveDaily) || 0;
  if (streakMiss <= 0) {
    return interaction.reply({
      content: "𝐓on Daily a déjà été récupéré ou tu n'en as pas manqué récemment.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const costXP = costFromStreakMiss(streakMiss, user.prestige, user.level);
  // Malus cumulé : celui d'une récupération précédente encore en cours est additionné, pas écrasé.
  const { malusDaily: malus, malusDuration } = malusApresRecuperation(user, streakMiss);

  // Solde = XP totale réelle (XP du prestige en cours + blocs des prestiges passés). Le champ careerXP peut être absent
  // (anciens documents) ou en retard : il ne sert pas au calcul.
  const soldeAvant = carriereDerivee(user);
  if (soldeAvant < costXP) {
    return interaction.reply({
      content: `Solde insuffisant : il faut \`${costXP.toLocaleString("fr-FR")} XP\`. Solde actuel: \`${soldeAvant.toLocaleString("fr-FR")}\`.`,
      flags: MessageFlags.Ephemeral,
    });
  }

  // On defer tout de suite : le rendu canvas prend un peu de temps (avatar + fond)
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  // Le solde restant fixe le prestige, le niveau et l'XP du prestige : une perte peut faire redescendre.
  const soldeApres = soldeAvant - costXP;
  const apres = etatDepuisCarriere(soldeApres);
  const avant = { prestige: Number(user.prestige) || 0, niveau: Number(user.level) || 0 };

  // Écriture conditionnelle : même XP, même Daily manqué et même dernier Daily qu'à la lecture. Sinon rien n'est débité :
  // un message gagné ou une autre récupération entre-temps refuse l'opération au lieu d'écraser l'XP.
  const recuperee = await User.findOneAndUpdate(
    {
      serverID: interaction.guild.id,
      userID: interaction.user.id,
      lostConsecutiveDaily: streakMiss,
      xp: user.xp,
      lastDaily: user.lastDaily ?? null,
    },
    {
      $set: {
        careerXP: soldeApres,
        prestige: apres.prestige,
        level: apres.level,
        xp: apres.xp,
        consecutiveDaily: streakMiss,
        lostConsecutiveDaily: 0,
        malusDaily: malus,
        malusDuration,
        lastDaily: new Date(),
      },
    },
    { returnDocument: 'after' }
  );
  if (!recuperee) {
    return interaction.editReply({ content: await messageEchecRecuperation(interaction), files: [], components: [] });
  }

  // Rôles de niveau d'après le nouvel état. Le rapport dit ce qui a été retiré, attribué ou refusé.
  const rapport = await synchroniserRolesNiveau(interaction.guild, interaction.member, interaction.guild.id, {
    prestige: apres.prestige,
    niveau: apres.level,
  });
  const descente = texteDescente(avant, apres) !== "Non";

  try {
    const logChannel = await getLogChannel(interaction, "rattrapageXp");
    if (logChannel) {
      const embed = new EmbedBuilder()
        .setColor(rapport.echecs.length ? "Red" : "Orange")
        .setAuthor({
          name: interaction.user.tag,
          iconURL: interaction.user.displayAvatarURL({ dynamic: true }),
        })
        .setTitle("Rattrapage du Daily en XP")
        .addFields(
          { name: "Série manquée", value: `\`${streakMiss}\` jour${streakMiss > 1 ? "s" : ""} 🔥`, inline: true },
          { name: "Coût", value: `\`${costXP.toLocaleString("fr-FR")} XP\``, inline: true },
          { name: "Solde XP", value: `\`${soldeAvant.toLocaleString("fr-FR")} → ${soldeApres.toLocaleString("fr-FR")}\``, inline: true },
          { name: "Statut avant", value: `Prestige \`${avant.prestige}\` • Niveau \`${avant.niveau}\``, inline: true },
          { name: "Statut après", value: `Prestige \`${apres.prestige}\` • Niveau \`${apres.level}\``, inline: true },
          { name: "Descente", value: texteDescente(avant, apres), inline: true },
          { name: "Rôle de niveau", value: texteRoleNiveau(rapport) },
          { name: "Rôles retirés", value: texteRolesRetires(rapport) },
          { name: "Malus", value: `\`${malus}\` XP pendant \`${malusDuration}\` jour${malusDuration > 1 ? "s" : ""}`, inline: true },
        )
        .setTimestamp();
      if (rapport.echecs.length) embed.addFields({ name: "⚠️ Échecs", value: rapport.echecs.join("\n") });

      await logChannel.send({ embeds: [embed] });
    }
  } catch (erreur) {
    journaliserErreur("daily : journal du rattrapage en XP")(erreur);
  }

  const buffer = await renderDailyRecoveryCardRankStyle({
    avatarURL: interaction.user.displayAvatarURL({
      extension: "png",
      size: 128,
      forceStatic: true,
    }),
    username: interaction.user.username,
    prestige: apres.prestige,
    level: apres.level,
    roleColor: highestRoleColor,
    streak: streakMiss,
    costCareer: costXP,
    balanceCareer: soldeApres,
    balanceFalconix: Number(user.falconix) || 0,
    falconixActif: await falconixActifServeur(interaction.guild.id),
    preview: null,
    title: "Rattrapage effectué en XP",
    showCheck: true,
  });

  const file = new AttachmentBuilder(buffer, { name: "recupdaily_success.png" });
  const lignes = [];
  if (descente) lignes.push(`⬇️丨𝐓u redescends : ${texteDescente(avant, apres)}. Ton rôle de niveau est mis à jour.`);
  if (rapport.echecs.length) {
    lignes.push(`⚠️丨𝐂ertains rôles n'ont pas pu être mis à jour : ${rapport.echecs.join(" ; ")}. Un admin doit vérifier les permissions du bot.`);
  }
  return interaction.editReply({ content: lignes.length ? lignes.join("\n") : undefined, files: [file], components: [] });
}

async function payerRecuperationFalconix(interaction) {
  const highestRoleColor = couleurRoleDuMembre(interaction.member);
  const user = await User.findOne({ serverID: interaction.guild.id, userID: interaction.user.id });
  if (!user) return interaction.reply({ content: "Utilisateur introuvable.", flags: MessageFlags.Ephemeral });

  const streakMiss = Number(user.lostConsecutiveDaily) || 0;
  if (streakMiss <= 0) {
    return interaction.reply({
      content: "𝐓on Daily a déjà été récupéré ou tu n'en as pas manqué récemment.",
      flags: MessageFlags.Ephemeral,
    });
  }
  const jetonsDispo = Number(user.jetonsRattrapage) || 0;
  const falconixActif = await falconixActifServeur(interaction.guild.id);
  if (jetonsDispo < 1 && !falconixActif) {
    return interaction.reply({
      content: "Les Falconix sont désactivés sur ce serveur : seul un **jeton de rattrapage** peut payer cette récupération.",
      flags: MessageFlags.Ephemeral,
    });
  }
  if (jetonsDispo < 1 && (Number(user.falconix) || 0) < 1) {
    return interaction.reply({
      content: "Il faut **1 Falconix** ou un jeton de rattrapage pour payer cette récupération.",
      flags: MessageFlags.Ephemeral,
    });
  }

  // On defer tout de suite : le rendu canvas prend un peu de temps (avatar + fond)
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  // Malus cumulé : celui d'une récupération précédente encore en cours est additionné, pas écrasé.
  const { malusDaily: malus, malusDuration } = malusApresRecuperation(user, streakMiss);

  // Un jeton de rattrapage est consommé à la place des Falconix. Écriture conditionnelle : une seule récupération possible,
  // et la monnaie payée doit encore être là à l'écriture (jamais de solde négatif si elle a été dépensée entre-temps).
  const falcBefore = Number(user.falconix) || 0;
  const avecJeton = jetonsDispo >= 1;
  const monnaie = avecJeton ? "jetonsRattrapage" : "falconix";
  const recuperee = await User.findOneAndUpdate(
    {
      serverID: interaction.guild.id,
      userID: interaction.user.id,
      lostConsecutiveDaily: streakMiss,
      lastDaily: user.lastDaily ?? null,
      [monnaie]: { $gte: 1 },
    },
    {
      $set: { consecutiveDaily: streakMiss, lostConsecutiveDaily: 0, malusDaily: malus, malusDuration, lastDaily: new Date() },
      $inc: { [monnaie]: -1 },
    },
    { returnDocument: 'after' }
  );
  if (!recuperee) {
    return interaction.editReply({ content: await messageEchecRecuperation(interaction), files: [], components: [] });
  }
  user.falconix = recuperee.falconix;
  user.jetonsRattrapage = recuperee.jetonsRattrapage;

  try {
    const logChannel = await getLogChannel(interaction, "rattrapageFalconix");
    if (logChannel) {
      const falcAfter = Number(user.falconix) || 0;

      const embed = new EmbedBuilder()
        .setColor("Blurple")
        .setAuthor({
          name: interaction.user.tag,
          iconURL: interaction.user.displayAvatarURL({ dynamic: true }),
        })
        .setTitle("Rattrapage du Daily en Falconix")
        .addFields(
          { name: "Série manquée", value: `\`${streakMiss}\` jour${streakMiss > 1 ? "s" : ""} 🔥`, inline: true },
          { name: "Coût", value: "`1 Falconix`", inline: true },
          { name: "Solde Falconix", value: `\`${falcBefore} → ${falcAfter}\``, inline: true },
          { name: "Statut", value: `Prestige \`${user.prestige}\` • Niveau \`${user.level}\``, inline: true },
          { name: "Malus", value: `\`${malus}\` XP pendant \`${malusDuration}\` jour${malusDuration > 1 ? "s" : ""}`, inline: true },
        )
        .setTimestamp();

      await logChannel.send({ embeds: [embed] });
    }
  } catch {
    console.error("Erreur lors de l'envoi du log", interaction);
  }

  const buffer = await renderDailyRecoveryCardRankStyle({
    avatarURL: interaction.user.displayAvatarURL({
      extension: "png",
      size: 128,
      forceStatic: true,
    }),
    username: interaction.user.username,
    prestige: user.prestige,
    level: user.level,
    roleColor: highestRoleColor,
    streak: streakMiss,
    costCareer: 0,
    costFalconix: 1,
    balanceCareer: carriereDerivee(user),
    balanceFalconix: user.falconix,
    falconixActif,
    preview: null,
    title: "Rattrapage effectué en Falconix",
    showCheck: true,
  });

  const file = new AttachmentBuilder(buffer, { name: "recupdaily_success_falconix.png" });
  return interaction.editReply({ files: [file], components: [] });
}

async function annulerRecuperationDaily(interaction) {
  const filter = { userID: interaction.user.id, serverID: interaction.guild.id };
  const updated = await User.findOneAndUpdate(filter, { $set: { lostConsecutiveDaily: 0 } }, { returnDocument: 'after' });
  if (!updated) {
    console.error("Utilisateur non trouvé pour CANCEL_RECUPDAILY_BUTTON", filter);
    return interaction.reply({ content: "Utilisateur introuvable.", flags: MessageFlags.Ephemeral });
  }
  return interaction.reply({
    content: "丨𝐓u as décidé de ne pas récupérer ton __𝐃aily__. 𝐐uelle audace ! 😅",
    flags: MessageFlags.Ephemeral,
  });
}

async function demanderSalonDaily(interaction) {
  return interaction.reply({
    content: "🙏🏻丨𝐂hoisis le salon du `𝐃aily` dans le menu ci-dessous.",
    components: [menuSalon("DAILY_SALON_SELECT", "Salon du Daily")],
    flags: MessageFlags.Ephemeral,
  });
}

async function enregistrerSalonDaily(interaction) {
  const salon = interaction.channels?.get(interaction.values[0]) ?? interaction.guild.channels.cache.get(interaction.values[0]);
  if (!salon) {
    return interaction.update({ content: "😵丨𝐒alon invalide. 𝐄ssaie avec un salon qui existe non ?", components: [] });
  }
  await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    { dailyChannelID: salon.id, dailyChannelName: salon.name },
    { upsert: true, returnDocument: 'after' }
  );
  return interaction.update({ content: `🤘丨𝐋e salon pour le \`𝐃aily\` a été mis à jour avec succès : **${salon.name}**.`, components: [] });
}

async function publierPanneauDaily(interaction, bot) {
  let serverConfig = await ServerConfig.findOne({
      serverID: interaction.guild.id,
  });

  if (!serverConfig || !serverConfig.dailyChannelID) {
      return interaction.reply({
          content: "Aucun salon pour le 𝐃aily n'est configuré pour ce serveur. Veuillez en __configurer__ un en séléctionnant `Modifié Salon`.",
          flags: MessageFlags.Ephemeral,
      });
  }

  const randomDescriptionDailyEmbed = messagesRandom.DailyEmbed[Math.floor(Math.random() * messagesRandom.DailyEmbed.length)];

  const DailyEmbed = new EmbedBuilder()
      .setColor("Orange")
      .setTitle(`――――――∈ 𝐑écompense journalière ! ∋――――――`)
      .setDescription(randomDescriptionDailyEmbed)
      .setThumbnail(interaction.guild.iconURL())
      .setFooter({
          text: `𝐂ordialement l'équipe ${interaction.guild.name}`,
          iconURL: interaction.guild.iconURL(),
      });

  const rowPushDaily = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
          .setCustomId("DAILYXP")
          .setLabel("💸丨𝐑écupérer l'𝐗𝐏.")
          .setStyle(ButtonStyle.Success)
  );

  const dailyChannel = bot.channels.cache.get(serverConfig.dailyChannelID);
  if (dailyChannel) {
      dailyChannel.send({
          embeds: [DailyEmbed],
          components: [rowPushDaily],
      }).catch(console.error);
  }

  await interaction.reply({
      content: "丨𝐋e message pour récupérer l'𝐗𝐏 journalier a été envoyé dans le salon configuré.",
      flags: MessageFlags.Ephemeral,
  });
}

async function reinitialiserDaily(interaction) {
  const serverID = interaction.guild.id;
  const serverConfig = await ServerConfig.findOne({ serverID: serverID });

  if (!serverConfig) {
    console.error('ServerConfig not found for server ID:', serverID);
    return;
  }

  serverConfig.dailyChannelID = null;
  serverConfig.dailyChannelName = null;

  try {
    await serverConfig.save();
    await interaction.reply({ content: 'Le __salon__ pour le 𝐃aily a été réinitialisé avec succès !', flags: MessageFlags.Ephemeral });
  } catch (error) {
    console.error('Error updating ServerConfig:', error);
  }
}

// Écran « Configuration du Daily » de /setconfig : salon, bonus Falconix (activation et taux de drop), puis le menu des réglages.
function construireVueDaily(serverConfig) {
  const hasChannel = estDefini(serverConfig?.dailyChannelName);
  const { actif, taux } = lireReglagesDailyFalconix(serverConfig);
  const falconixServeur = falconixActifPour(serverConfig);
  const embedDaily = new EmbedBuilder()
    .setTitle("`丨𝐂onfiguration du 𝐃aily丨`")
    .setDescription(
    `💵丨**𝐋a petite récompense qui fait plaisir !**

- **𝐔ne fois par jour ?** 𝐎ui, faut revenir 😏 (toute les 23h)
- **𝐁onus cumulatif ?** 𝐋es fidèles sont récompensés 🔥
- **𝐗𝐏 gratuit ?** 𝐂lairement oui.
- **𝐅alconix ?** ${!falconixServeur ? "𝐋es 𝐅alconix sont 𝐝ésactivés sur ce serveur 🚫 (section 𝐅alconix)" : actif ? `𝐎ui, \`${formaterTaux(taux)}\` de chance à chaque Daily 🪙` : "𝐍on, le 𝐃aily n'en donne plus 🚫"}

${ligneStatut("📌", "𝐒alon actuel", serverConfig?.dailyChannelName)}`
    )
    .setThumbnail("https://i.postimg.cc/7h7fFhbY/qsdqqq.png")
    .setColor(COULEUR_SETCONFIG);

  const rowDaily = new ActionRowBuilder().addComponents(
    boutonEnvoyer("DAILY_PUSH", hasChannel),
    boutonSalon("DAILY_BUTTON", hasChannel),
    boutonReinitialiser("DAILY_DESAC", !hasChannel),
  );
  const rowFalconix = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("DAILY_FALCONIX_TOGGLE")
      .setEmoji("🪙")
      .setLabel(actif ? "𝐃ésactiver les 𝐅alconix" : "𝐀ctiver les 𝐅alconix")
      .setStyle(actif ? ButtonStyle.Secondary : ButtonStyle.Success)
      .setDisabled(!falconixServeur),
    new ButtonBuilder()
      .setCustomId("DAILY_FALCONIX_TAUX")
      .setEmoji("🎲")
      .setLabel(`𝐓aux de drop : ${formaterTaux(taux)}`)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!falconixServeur),
  );

  return { embeds: [embedDaily], components: [rowDaily, rowFalconix, buildBaseSelectMenuRow("after")] };
}

const MESSAGE_ADMIN_DAILY = "Seuls les administrateurs peuvent modifier les réglages du Daily.";

function estAdministrateur(interaction) {
  return Boolean(interaction.memberPermissions?.has(PermissionsBitField.Flags.Administrator));
}

// Bouton « Activer / Désactiver les Falconix » : bascule le bonus, puis redessine le panneau.
async function basculerFalconixDaily(interaction) {
  if (!estAdministrateur(interaction)) {
    return interaction.reply({ content: MESSAGE_ADMIN_DAILY, flags: MessageFlags.Ephemeral });
  }
  const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id });
  const { actif } = lireReglagesDailyFalconix(serverConfig);
  const miseAJour = await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    { $set: { dailyFalconixActif: !actif } },
    { upsert: true, returnDocument: 'after' }
  );
  return interaction.update(construireVueDaily(miseAJour));
}

// Bouton « Taux de drop » : ouvre une fenêtre de saisie pré-remplie avec le taux actuel.
async function ouvrirTauxDaily(interaction) {
  if (!estAdministrateur(interaction)) {
    return interaction.reply({ content: MESSAGE_ADMIN_DAILY, flags: MessageFlags.Ephemeral });
  }
  const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id });
  const { taux } = lireReglagesDailyFalconix(serverConfig);
  const fenetre = new ModalBuilder()
    .setCustomId("DAILY_FALCONIX_TAUX_MODAL")
    .setTitle("Taux de drop du Daily")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("taux")
          .setLabel("Chance d'obtenir des Falconix (0 à 100 %)")
          .setPlaceholder("Exemple : 8 ou 12,5")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(6)
          .setValue(ecrireTaux(taux))
      )
    );
  return interaction.showModal(fenetre);
}

// Fenêtre du taux validée : le taux est enregistré, puis le panneau est redessiné.
async function enregistrerTauxDaily(interaction) {
  if (!estAdministrateur(interaction)) {
    return interaction.reply({ content: MESSAGE_ADMIN_DAILY, flags: MessageFlags.Ephemeral });
  }
  const taux = lireTauxDaily(interaction.fields.getTextInputValue("taux"));
  if (taux === null) {
    return interaction.reply({
      content: "Taux invalide : indique un nombre entre 0 et 100, par exemple `8` ou `12,5`.",
      flags: MessageFlags.Ephemeral,
    });
  }
  const miseAJour = await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    { $set: { dailyFalconixTaux: taux } },
    { upsert: true, returnDocument: 'after' }
  );
  const vue = construireVueDaily(miseAJour);
  if (interaction.isFromMessage()) return interaction.update(vue);
  return interaction.reply({ ...vue, flags: MessageFlags.Ephemeral });
}

module.exports = { reclamerDailyXP, ouvrirRecuperationDaily, payerRecuperationCarriere, payerRecuperationFalconix, annulerRecuperationDaily, demanderSalonDaily, publierPanneauDaily, reinitialiserDaily, enregistrerSalonDaily, construireVueDaily, basculerFalconixDaily, ouvrirTauxDaily, enregistrerTauxDaily };
