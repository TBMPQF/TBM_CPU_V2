const { journaliserErreur } = require("../utils/erreurs");
const mongoose = require("mongoose");
const { configServeur } = require("../utils/configServeur");
const { falconixActifServeur, incrementationPrestige } = require("../utils/falconixServeur");
const { LMAX, blocPrestige, niveauDepuisXp } = require("../utils/niveaux");
const { synchroniserRolesNiveau } = require("../utils/rolesNiveaux");
const User = mongoose.models.User || require("../models/experience");

// options.gainAtomique : l'XP a déjà été ajoutée par un $inc (utils/experience.js). Dans ce cas levelUp
// ne réécrit jamais l'XP, elle met seulement le niveau à jour. Sans option : comportement d'origine.
async function levelUp(obj, userDoc, newXP, options = {}) {
  const gainAtomique = options.gainAtomique === true;
  const guild = obj.guild;
  const member = obj.member;
  const authorUser = obj.author ?? obj.user ?? member?.user;
  if (!guild || !member || !authorUser) return;

  const serverConfig = await configServeur(guild.id);
  if (!serverConfig) return;

  const chId = serverConfig.implicationsChannelID;
  const levelUpChannel = chId ? guild.channels.cache.get(chId) : null;
  const levelDownChannel = levelUpChannel;

  const fresh = await User.findOne({ userID: userDoc.userID, serverID: guild.id });
  if (!fresh) return;

  const p = fresh.prestige || 0;
  const oldLevel = Math.max(p > 0 ? 1 : 0, fresh.level || 0);
  const prevXp = fresh.xp ?? 0;
  // En mode atomique, la base est la plus grande des deux valeurs : un gain concurrent déjà écrit
  // ne doit jamais faire paraître un recul de l'XP (donc une descente de niveau à tort).
  const xpCible = gainAtomique ? Math.max(newXP ?? 0, prevXp) : newXP;
  const deltaXP = (xpCible ?? 0) - prevXp;
  const target = Math.min(niveauDepuisXp(xpCible, p), LMAX + 1);

  // Passage au prestige suivant (niveau 51 atteint). L'XP au-delà du seuil est reportée sur le nouveau prestige : elle
  // compte dans l'XP totale, comme toutes les XP gagnées.
  const prestigeThreshold = blocPrestige(p);
  if (xpCible >= prestigeThreshold) {
    const excedent = xpCible - prestigeThreshold;
    const niveauNouveau = Math.min(LMAX, niveauDepuisXp(excedent, p + 1));
    const res = await User.updateOne(
      {
        userID: fresh.userID,
        serverID: guild.id,
        prestige: p,
        level: { $lte: LMAX },
        xp: { $gte: prestigeThreshold },
      },
      {
        $inc: { ...incrementationPrestige(await falconixActifServeur(guild.id)), xp: -prestigeThreshold },
        $set: { level: niveauNouveau },
      }
    );

    if (res.modifiedCount > 0) {
      const newPrestige = p + 1;

      userDoc.prestige = newPrestige;
      userDoc.level = niveauNouveau;
      userDoc.xp = excedent;

      if (levelUpChannel) {
        levelUpChannel.send(`**${authorUser}丨** 𝐓u viens de passer au Prestige **\`${newPrestige}\`** ! - ⭐`);
      }

      // Le rôle du prestige précédent est retiré, celui du nouveau prestige et du niveau atteint est attribué.
      const rapport = await synchroniserRolesNiveau(guild, member, guild.id, { prestige: newPrestige, niveau: niveauNouveau });
      if (levelUpChannel && rapport.ajoute && rapport.roleVise) {
        const roleObj = guild.roles.cache.get(rapport.roleVise.id);
        if (roleObj) levelUpChannel.send(`**丨** 𝐓u débloques le grade ${roleObj}. 𝐅élicitations ! - 🎉`);
      }
    }
    return;
  }

  if (target > oldLevel && target <= LMAX) {
      await User.updateOne(
        { userID: fresh.userID, serverID: guild.id, level: { $lt: target } },
        { $set: gainAtomique ? { level: target } : { level: target, xp: newXP } }
      );

      const after = await User.findOne({ userID: fresh.userID, serverID: guild.id });
      const effectiveLevel = Math.max(p > 0 ? 1 : 0, after?.level ?? oldLevel);

      userDoc.level = effectiveLevel;
      userDoc.xp    = xpCible;

      if (levelUpChannel && effectiveLevel > oldLevel) {
        levelUpChannel.send(`**${authorUser}丨** 𝐓u viens de passer au niveau **\`${effectiveLevel}\`** ! - :worm:`);
      }

      const rapport = await synchroniserRolesNiveau(guild, member, guild.id, { prestige: p, niveau: effectiveLevel });
      await member.fetch(true).catch(journaliserErreur("montée de niveau : rechargement du membre"));

      if (levelUpChannel && rapport.ajoute && rapport.roleVise && effectiveLevel !== 1) {
        const roleObj = guild.roles.cache.get(rapport.roleVise.id) || await guild.roles.fetch(rapport.roleVise.id).catch(() => null);
        if (roleObj) levelUpChannel.send(`**丨** 𝐓u débloques le grade ${roleObj}. 𝐅élicitations ! - 🎉`);
      }
      return;
    }

  if (target < oldLevel && deltaXP < 0) {
    const clamped = Math.max(p > 0 ? 1 : 0, target);
    const res = await User.updateOne(
      { userID: fresh.userID, serverID: guild.id, prestige: p, level: oldLevel },
      { $set: { level: clamped, xp: newXP } }
    );

    if (res.modifiedCount > 0) {
      userDoc.level = clamped;
      userDoc.xp = newXP;

      if (levelDownChannel) {
        levelDownChannel.send(`**${authorUser}丨** 𝐓u descends au niveau **\`${clamped}\`**… Courage !`);
      }

      await synchroniserRolesNiveau(guild, member, guild.id, { prestige: p, niveau: clamped });
    }
    return;
  }

  // Écriture de l'XP d'origine. En mode atomique elle est déjà faite par $inc : une réécriture absolue
  // perdrait les gains concurrents, on ne la refait donc pas.
  if (!gainAtomique) {
    await User.updateOne(
      { userID: fresh.userID, serverID: guild.id, prestige: p, level: oldLevel },
      { $set: { xp: newXP } }
    );
  }
  userDoc.xp = xpCible;
}

module.exports = levelUp;
