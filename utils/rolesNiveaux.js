// Rôles de niveau (/setconfig, « Rôles des niveaux ») : un seul rôle de niveau par membre, celui du palier atteint dans son
// prestige. Tout changement de niveau ou de prestige passe par synchroniserRolesNiveau, qui renvoie un rapport (rôles retirés,
// rôle attribué, refus) utilisé par les journaux.
const ServerRole = require("../models/serverRole");

const PRESTIGE_MAX_ROLES = 10;
// Paliers de l'ancien format de stockage (tableau par index), qui sont aussi les niveaux proposés dans /setconfig.
const PALIERS_ANCIENS = [1, 2, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50];

function normaliserStocke(valeur) {
  if (!valeur) return { id: undefined, nom: undefined };
  if (Array.isArray(valeur)) return { id: valeur[0], nom: valeur[1] };
  if (typeof valeur === "string") return { id: valeur, nom: undefined };
  return { id: undefined, nom: undefined };
}

// Récompenses de chaque prestige (0 à 10), triées par niveau : { level, roleId, roleName }.
async function lireRecompenses(serverID) {
  const doc = await ServerRole.findOne({ serverID });
  const parPrestige = {};
  for (let i = 0; i <= PRESTIGE_MAX_ROLES; i += 1) parPrestige[i] = [];
  if (!doc) return parPrestige;

  for (let i = 0; i <= PRESTIGE_MAX_ROLES; i += 1) {
    const donnees = doc[`prestige${i}Roles`];
    const ajouter = (cle, valeur) => {
      const { id, nom } = normaliserStocke(valeur);
      const niveau = Number(cle);
      if (Number.isFinite(niveau) && id) parPrestige[i].push({ level: niveau, roleId: id, roleName: nom || "" });
    };
    if (donnees && typeof donnees.get === "function") {
      donnees.forEach((valeur, cle) => ajouter(cle, valeur));
    } else if (donnees && typeof donnees === "object" && !Array.isArray(donnees)) {
      Object.entries(donnees).forEach(([cle, valeur]) => ajouter(cle, valeur));
    } else if (Array.isArray(donnees)) {
      PALIERS_ANCIENS.forEach((niveau, idx) => {
        if (donnees[idx]) parPrestige[i].push({ level: niveau, roleId: donnees[idx], roleName: "" });
      });
    }
    parPrestige[i].sort((a, b) => a.level - b.level);
  }
  return parPrestige;
}

// Rôle du niveau : le palier le plus haut qui ne dépasse pas le niveau. Au niveau 0 il n'y a pas de rôle de niveau.
function choisirRecompense(recompenses, niveau) {
  if (!(niveau >= 1)) return null;
  let choisie = null;
  for (const recompense of recompenses) {
    if (recompense.level > niveau) break;
    choisie = recompense;
  }
  return choisie;
}

async function trouverRole(guild, roleId) {
  try {
    return guild.roles.cache.get(roleId) ?? (await guild.roles.fetch(roleId)) ?? null;
  } catch {
    return null;
  }
}

// Remet les rôles de niveau du membre en accord avec son prestige et son niveau : retire les autres rôles de niveau configurés
// (y compris ceux d'un prestige perdu) et attribue celui du palier atteint. Ne lève pas d'erreur : chaque refus est noté dans
// `echecs` du rapport, pour que le journal le dise.
async function synchroniserRolesNiveau(guild, member, serverID, { prestige, niveau }) {
  const rapport = { roleVise: null, porte: true, ajoute: false, retires: [], echecs: [] };
  if (!guild || !member) {
    rapport.echecs.push("membre introuvable : rôles de niveau non mis à jour");
    return rapport;
  }

  let parPrestige;
  try {
    parPrestige = await lireRecompenses(serverID);
  } catch (erreur) {
    rapport.echecs.push(`lecture des rôles de niveau impossible (${erreur?.message ?? "erreur"})`);
    return rapport;
  }
  const voulue = choisirRecompense(parPrestige[prestige] || [], niveau);

  // Tous les rôles de niveau configurés, sauf celui qui doit rester.
  const aRetirer = new Map();
  for (const recompenses of Object.values(parPrestige)) {
    for (const recompense of recompenses) {
      if (!voulue || recompense.roleId !== voulue.roleId) aRetirer.set(recompense.roleId, recompense);
    }
  }
  for (const [roleId, recompense] of aRetirer) {
    if (!member.roles.cache.has(roleId)) continue;
    const role = await trouverRole(guild, roleId);
    const nom = role?.name ?? recompense.roleName ?? roleId;
    if (!role) {
      rapport.echecs.push(`${nom} : rôle introuvable sur le serveur`);
    } else if (!role.editable) {
      rapport.echecs.push(`${nom} : retrait impossible (rôle au-dessus de celui du bot)`);
    } else {
      try {
        await member.roles.remove(role);
        rapport.retires.push({ id: roleId, nom });
      } catch (erreur) {
        rapport.echecs.push(`${nom} : retrait refusé (${erreur?.message ?? "erreur"})`);
      }
    }
  }

  if (voulue) {
    const role = await trouverRole(guild, voulue.roleId);
    rapport.roleVise = { id: voulue.roleId, nom: role?.name ?? voulue.roleName ?? voulue.roleId };
    rapport.porte = member.roles.cache.has(voulue.roleId);
    if (!rapport.porte) {
      if (!role) {
        rapport.echecs.push(`${rapport.roleVise.nom} : rôle introuvable sur le serveur`);
      } else if (!role.editable) {
        rapport.echecs.push(`${rapport.roleVise.nom} : attribution impossible (rôle au-dessus de celui du bot)`);
      } else {
        try {
          await member.roles.add(role);
          rapport.ajoute = true;
          rapport.porte = true;
        } catch (erreur) {
          rapport.echecs.push(`${rapport.roleVise.nom} : attribution refusée (${erreur?.message ?? "erreur"})`);
        }
      }
    }
  }
  return rapport;
}

// Textes du rapport pour les journaux.
function texteRoleNiveau(rapport) {
  if (!rapport.roleVise) return "aucun (pas de rôle configuré pour ce niveau)";
  if (!rapport.porte) return `${rapport.roleVise.nom} : non attribué (voir les échecs)`;
  return rapport.ajoute ? `${rapport.roleVise.nom} (attribué)` : `${rapport.roleVise.nom} (déjà porté)`;
}

function texteRolesRetires(rapport) {
  return rapport.retires.length ? rapport.retires.map((role) => role.nom).join(", ") : "aucun";
}

module.exports = { lireRecompenses, choisirRecompense, synchroniserRolesNiveau, texteRoleNiveau, texteRolesRetires };
