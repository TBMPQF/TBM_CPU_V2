// Statistiques Apex Legends : bouton « statistique », modale d'enregistrement et carte de rang.
// Code extrait de Events/interactionCreate.js, sans changement de comportement.
// gererApexStats renvoie true quand l'interaction a été traitée ici, false sinon.
const {
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
} = require("discord.js");
const axios = require("axios");
const config = require("../config");
const ApexStats = require("../models/apexStats");
const { createCanvas, loadImage } = require("@napi-rs/canvas");

async function gererApexStats(interaction) {
  // Bouton statistique d'Apex Legends
  const STATS_BTN_ID    = 'STATS_APEX_BUTTON';
  const MODAL_CUSTOMID = 'APEX_REGISTER_MODAL';
  const INPUT_PLATFORM = 'platform';
  const INPUT_USERNAME = 'gameUsername';
  const imageCache = new Map();

  const CUSTOM_LEGEND_BACKGROUNDS = {
    Alter: "https://i.postimg.cc/WbFwxWb2/602037c32b79-alter-is-already-causing-chaos-in-apex-legends.jpg",
    Conduit: "https://i.postimg.cc/FsdVwWsK/Conduit-Apex-Legends-2.jpg",
    Ballistic: "https://i.postimg.cc/BQLBRYQ6/1312497.jpg",
    Catalyst: "https://i.postimg.cc/yYgy2QY1/images.jpg",
    Sparrow: "https://i.postimg.cc/SN2fHTNx/120932295.avif"
  };

  function getRankColor(rank) {
    switch ((rank || '').toLowerCase()) {
      case 'bronze': return '#cd7f32';
      case 'silver': return '#bdc3c7';
      case 'gold': return '#f1c40f';
      case 'platinum': return '#1abc9c';
      case 'diamond': return '#3498db';
      case 'master': return '#9b59b6';
      case 'predator': return '#e74c3c';
      default: return '#95a5a6';
    }
  }
  function normalizePlatform(raw) {
    const s = String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
    if (['pc', 'steam', 'origin'].includes(s)) return 'PC';
    if (['ps', 'psn', 'ps4', 'ps5', 'playstation'].includes(s)) return 'PS4';
    if (['xbox', 'xb', 'xone', 'x1', 'xseries', 'seriesx', 'seriesxs'].includes(s)) return 'X1';
    if (['switch', 'ns', 'nintendo', 'nsw'].includes(s)) return 'SWITCH';
    return null;
  }
  function getRankThumbnail(rankName = '') {
    switch (rankName.toLowerCase()) {
      case 'bronze':   return 'https://apexlegendsstatus.com/assets/badges/badges_new/you_re_tiering_me_apart_bronze_rs15.png';
      case 'silver':   return 'https://apexlegendsstatus.com/assets/badges/badges_new/you_re_tiering_me_apart_silver_rs7.png';
      case 'gold':     return 'https://apexlegendsstatus.com/assets/badges/badges_new/you_re_tiering_me_apart_gold_rs7.png';
      case 'platinum': return 'https://apexlegendsstatus.com/assets/badges/badges_new/you_re_tiering_me_apart_platinum_rs7.png';
      case 'diamond':  return 'https://apexlegendsstatus.com/assets/badges/badges_new/you_re_tiering_me_apart_diamond_rs7.png';
      case 'master':   return 'https://apexlegendsstatus.com/assets/badges/badges_new/you_re_tiering_me_apart_master_rs7.png';
      case 'predator': return 'https://apexlegendsstatus.com/assets/badges/badges_new/you_re_tiering_me_apart_apex_predator_rs7.png';
      default: return null;
    }
  }
  function stylizeFirstLetter(text = '') {
    const map = { A:'𝐀',B:'𝐁',C:'𝐂',D:'𝐃',E:'𝐄',F:'𝐅',G:'𝐆',H:'𝐇',I:'𝐈',J:'𝐉',K:'𝐊',L:'𝐋',M:'𝐌',N:'𝐍',O:'𝐎',P:'𝐏',Q:'𝐐',R:'𝐑',S:'𝐒',T:'𝐓',U:'𝐔',V:'𝐕',W:'𝐖',X:'𝐗',Y:'𝐘',Z:'𝐙' };
    if (!text) return text;
    return map[text[0].toUpperCase()]
      ? map[text[0].toUpperCase()] + text.slice(1)
      : text;
  }
  async function loadCachedImage(url) {
    if (!url) return null;
    if (imageCache.has(url)) return imageCache.get(url);

    try {
      const img = await loadImage(url);
      imageCache.set(url, img);
      return img;
    } catch {
      return null;
    }
  }
  const ROMAN_DIV = {
    1: "I",
    2: "II",
    3: "III",
    4: "IV"
  };
  function drawStaticLightning(ctx, x, y, height, baseColor) {
    function lightenColor(hex, percent = 60) {
      const num = parseInt(hex.replace("#", ""), 16);
      let r = (num >> 16) + percent;
      let g = ((num >> 8) & 0xff) + percent;
      let b = (num & 0xff) + percent;

      r = Math.min(255, r);
      g = Math.min(255, g);
      b = Math.min(255, b);

      return `rgb(${r},${g},${b})`;
    }

    const color = baseColor.startsWith("#")
      ? lightenColor(baseColor)
      : baseColor;

    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4 + Math.random() * 0.6;
    ctx.shadowColor = color;
    ctx.shadowBlur = 12;

    ctx.beginPath();

    let cx = x;
    let cy = y;
    ctx.moveTo(cx, cy);

    const segments = 6 + Math.floor(Math.random() * 3);
    const maxOffset = 12;

    for (let i = 0; i < segments; i++) {
      cx += (Math.random() - 0.5) * maxOffset;
      cy += height / segments;
      ctx.lineTo(cx, cy);
    }

    ctx.stroke();

    ctx.shadowBlur = 0;
  }
  async function getLegendBackground(data) {
    const assets = data?.legends?.selected?.ImgAssets || {};
    const legendName = data?.legends?.selected?.LegendName;

    const apiUrl =
      assets.banner ||
      assets.background ||
      assets.card ||
      assets.icon ||
      null;

    if (apiUrl) {
      const img = await loadCachedImage(apiUrl);
      if (img) return img;
    }

    if (legendName && CUSTOM_LEGEND_BACKGROUNDS[legendName]) {
      const img = await loadCachedImage(
        CUSTOM_LEGEND_BACKGROUNDS[legendName]
      );
      if (img) return img;
    }

    if (CUSTOM_LEGEND_BACKGROUNDS.default) {
      return await loadCachedImage(CUSTOM_LEGEND_BACKGROUNDS.default);
    }

    return null;
  }
  if (interaction.isButton() && interaction.customId === STATS_BTN_ID) {
    const discordId = interaction.user.id;
    const user = await ApexStats.findOne({ discordId });

    if (!user) {
      const modal = new ModalBuilder()
        .setCustomId(MODAL_CUSTOMID)
        .setTitle('Apex Legends — Enregistrement');

      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId(INPUT_PLATFORM)
            .setLabel('Plateforme (PC / PS / XBOX / SWITCH)')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId(INPUT_USERNAME)
            .setLabel('Identifiant en jeu')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
        )
      );

      await interaction.showModal(modal);
      return true;
    }

    await fetchAndReplyApexStats(interaction, user);
    return true;
  }

  if (interaction.isModalSubmit() && interaction.customId === MODAL_CUSTOMID) {
    const platform = normalizePlatform(
      interaction.fields.getTextInputValue(INPUT_PLATFORM)
    );

    if (!platform) {
      await interaction.reply({
        content: "Plateforme invalide (**PC / PS / XBOX / SWITCH**)",
        flags: MessageFlags.Ephemeral
      });
      return true;
    }

    const user = await ApexStats.findOneAndUpdate(
      { discordId: interaction.user.id },
      {
        $set: {
          discordId: interaction.user.id,
          username: interaction.user.username,
          platform,
          gameUsername: interaction.fields.getTextInputValue(INPUT_USERNAME)
        }
      },
      { upsert: true, new: true }
    );
    await fetchAndReplyApexStats(interaction, user);
    return true;
  }
  async function fetchAndReplyApexStats(interaction, user) {
    if (!interaction.deferred && !interaction.replied) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    }

    try {
      const { data } = await axios.get(
        "https://api.mozambiquehe.re/bridge",
        {
          params: {
            auth: config.apex_api,
            player: user.gameUsername,
            platform: user.platform
          },
          timeout: 12000
        }
      );

      const rankData = data?.global?.rank || {};
      const currentRp = Number(rankData.rankScore) || 0;
      const rankName  = rankData.rankName || "Unranked";
      const rankDiv   = Number(rankData.rankDiv) || null;
      const legend    = data?.legends?.selected?.LegendName ?? "—";
      const legendImg = await getLegendBackground(data);

      const avatarURL = interaction.user.displayAvatarURL({ extension: "png", size: 64 });
      const avatarImg = await loadCachedImage(avatarURL);

      const now = new Date();

      let diff = 0;
      if (typeof user.lastRankScore === "number") {
        diff = currentRp - user.lastRankScore;
        if (Math.abs(diff) > 3000) diff = 0;
      }

      if (diff !== 0) {
        user.dailyRpGained  += diff;
        user.weeklyRpGained += diff;
      }

      user.lastRankScore  = currentRp;
      user.lastActivityAt = now;
      user.server ||= interaction.guild?.name || "Unknown";
      await user.save();

      const RANK_TABLE = {
        Rookie:   { base: 0,    step: 250 },
        Bronze:   { base: 1000, step: 500 },
        Silver:   { base: 3250, step: [500, 500, 500, 750] },
        Gold:     { base: 5500, step: 750 },
        Platinum: { base: 8500, step: [750, 750, 1000, 1000] },
        Diamond:  { base: 12000,step: 1000 },
        Master:   { base: 16000,step: null }
      };

      let divisionBase = 0;
      let divisionSize = 1;
      const rankCfg = RANK_TABLE[rankName];

      if (rankCfg && rankDiv) {
        if (Array.isArray(rankCfg.step)) {
          divisionBase = rankCfg.base;
          for (let i = 4; i > rankDiv; i--) {
            divisionBase += rankCfg.step[4 - i];
          }
          divisionSize = rankCfg.step[4 - rankDiv];
        } else {
          divisionBase = rankCfg.base + (4 - rankDiv) * rankCfg.step;
          divisionSize = rankCfg.step;
        }
      }

      const rpInDiv  = Math.max(0, currentRp - divisionBase);
      const progress = Math.min(rpInDiv / divisionSize, 1);

      const badgeImg = await loadCachedImage(getRankThumbnail(rankName));
      const rankColor = getRankColor(rankName);

      const canvas = createCanvas(1100, 280);
      const ctx = canvas.getContext("2d");

      if (legendImg) {
        ctx.filter = "blur(4px)";
        ctx.drawImage(legendImg, 0, 0, 1100, 280);
        ctx.filter = "none";
      } else {
        ctx.fillStyle = "#0e1116";
        ctx.fillRect(0, 0, 1100, 280);
      }

      const vignette = ctx.createRadialGradient(550, 140, 180, 550, 140, 520);
      vignette.addColorStop(0, "rgba(0,0,0,0.25)");
      vignette.addColorStop(1, "rgba(0,0,0,0.75)");
      ctx.fillStyle = vignette;
      ctx.fillRect(0, 0, 1100, 280);

      const avatarSize = 32;
      const avatarX = 50;
      const avatarY = 30;

      if (avatarImg) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(avatarX + avatarSize / 2, avatarY + avatarSize / 2, avatarSize / 2, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        ctx.drawImage(avatarImg, avatarX, avatarY, avatarSize, avatarSize);
        ctx.restore();

        ctx.strokeStyle = rankColor;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(avatarX + avatarSize / 2, avatarY + avatarSize / 2, avatarSize / 2, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.font = "bold 36px FalconMath";
      ctx.fillStyle = "#ffffff";
      ctx.fillText(stylizeFirstLetter(user.gameUsername), avatarX + avatarSize + 14, 55);

      ctx.font = "22px FalconMath";
      ctx.fillStyle = "#e0e6f0";
      ctx.fillText(`𝐋égende : ${stylizeFirstLetter(legend)}`, 50, 100);

      ctx.font = "bold 26px FalconMath";
      ctx.fillStyle = rankColor;
      ctx.fillText(
        `${rankName}${rankDiv ? ` ${ROMAN_DIV[rankDiv]}` : ""}`,
        50,
        138
      );

      ctx.font = "20px FalconMath";
      ctx.fillStyle = "#ffffff";
      ctx.fillText(`RP : ${currentRp.toLocaleString("fr-FR")}`, 50, 170);

      if (user.dailyRpGained !== 0) {
        ctx.fillStyle = user.dailyRpGained > 0 ? "#2ecc71" : "#e74c3c";
        ctx.fillText(
          `${user.dailyRpGained > 0 ? "+" : ""}${user.dailyRpGained.toLocaleString("fr-FR")} RP aujourd’hui`,
          50,
          200
        );
      }

      const barX = 50, barY = 230, barW = 520, barH = 22;

      ctx.fillStyle = "rgba(255,255,255,0.18)";
      ctx.beginPath();
      ctx.roundRect(barX, barY, barW, barH, barH / 2);
      ctx.fill();

      if (progress > 0) {
        const grad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
        grad.addColorStop(0, rankColor);
        grad.addColorStop(1, "rgba(255,255,255,0.85)");

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.roundRect(barX, barY, Math.max(barH, barW * progress), barH, barH / 2);
        ctx.fill();
      }

      if (rpInDiv > 0 && progress > 0) {
        const count = Math.min(10, Math.max(1, Math.ceil(progress * 10)));
        const usable = barW * progress;

        for (let i = 0; i < count; i++) {
          const x = barX + 10 + Math.random() * (usable - 20);
          drawStaticLightning(ctx, x, barY + 3, barH - 6, rankColor);
        }
      }

      ctx.font = "16px FalconMath";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.shadowColor = "rgba(0,0,0,0.7)";
      ctx.shadowBlur = 6;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(
        `${rpInDiv.toLocaleString("fr-FR")} / ${divisionSize.toLocaleString("fr-FR")} RP`,
        barX + barW - 12,
        barY + barH / 2
      );
      ctx.shadowBlur = 0;
      ctx.textAlign = "left";

      if (badgeImg) {
        ctx.save();
        ctx.shadowColor = rankColor;
        ctx.shadowBlur = 28;
        ctx.drawImage(badgeImg, 920, 42, 140, 140);
        ctx.restore();
      }

      if (user.weeklyRpGained !== 0) {
        ctx.font = "18px FalconMath";
        ctx.fillStyle = user.weeklyRpGained > 0 ? "#2ecc71" : "#e74c3c";
        ctx.textAlign = "center";
        ctx.shadowColor = "rgba(0,0,0,0.6)";
        ctx.shadowBlur = 6;
        ctx.fillText(
          `${user.weeklyRpGained > 0 ? "+" : ""}${user.weeklyRpGained.toLocaleString("fr-FR")} RP semaine`,
          990,
          205
        );
        ctx.shadowBlur = 0;
        ctx.textAlign = "left";
      }

      await interaction.editReply({
        files: [{ attachment: canvas.toBuffer("image/png"), name: "apex-rank.png" }]
      });

    } catch (err) {
      console.error("[APEX PNG]", err);
      await interaction.editReply({
        content: "❌ Erreur lors de la récupération des stats Apex."
      });
    }
  }

  return false;
}

module.exports = { gererApexStats };
