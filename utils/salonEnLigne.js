// Salon vocal « En ligne » : affiche le nombre de membres connectés, par exemple « 丨𝐎n𝐋ine 12 / 340 ».
//
// Version allégée. L'ancienne rechargeait tous les membres avec leurs présences et renommait le salon à
// chaque minute :
// - le compte se lit dans le cache, que la passerelle tient à jour (intent GuildPresences) ;
// - le rechargement complet des membres n'a lieu qu'au plus toutes les RECHARGEMENT_MEMBRES_MS ;
// - le salon n'est renommé qu'au plus toutes les CADENCE_RENOMMAGE_MS. Discord limite les renommages à deux
//   par dix minutes et par salon : au-delà, les requêtes attendent en file. Entre deux renommages, le compte
//   continue d'être lu, et le renommage suivant affiche le total du moment ;
// - un renommage raté n'est pas suivi d'une remise à zéro « de secours » : le passage suivant recalcule.

const { ChannelType, PermissionFlagsBits } = require("discord.js");
const { renommerSiChange } = require("./renommage");

const NOM_SALON = "丨𝐎n𝐋ine";
const RECHARGEMENT_MEMBRES_MS = 10 * 60 * 1000;
const CADENCE_RENOMMAGE_MS = 5 * 60 * 1000;

const enCours = new Set();             // serveurs dont un passage est en cours
const dernierRechargement = new Map(); // serveur -> instant de la dernière tentative de rechargement complet
const dernierRenommage = new Map();    // salon -> instant de la dernière tentative de renommage

function estDelaiConnexion(erreur) {
  return erreur?.code === "UND_ERR_CONNECT_TIMEOUT" || erreur?.name === "ConnectTimeoutError";
}

// Relance seulement les délais de connexion, avec une attente croissante.
async function avecNouvelEssai(action, { essais = 2, attenteMs = 800 } = {}) {
  for (let i = 0; ; i++) {
    try {
      return await action();
    } catch (erreur) {
      if (!estDelaiConnexion(erreur) || i >= essais) throw erreur;
      await new Promise((resolve) => setTimeout(resolve, attenteMs * (i + 1)));
    }
  }
}

// Membres humains connectés (en ligne, inactifs ou ne pas déranger) et total des humains, d'après le cache.
function compterMembres(guild) {
  const humains = guild.members.cache.filter((m) => !m.user.bot);
  const enLigne = humains.filter((m) => ["online", "idle", "dnd"].includes(m.presence?.status)).size;
  return { enLigne, total: humains.size };
}

function construireNom(enLigne, total) {
  return `${NOM_SALON} ${enLigne} / ${total}`;
}

// Le renommage est-il permis maintenant ? Rien à faire si le nom est déjà bon ; sinon une tentative par cadence.
function renommageAutorise({ nomActuel, nouveauNom, dernierMs, maintenantMs }) {
  if (nomActuel === nouveauNom) return false;
  return dernierMs === null || maintenantMs - dernierMs >= CADENCE_RENOMMAGE_MS;
}

function trouverSalon(guild) {
  return guild.channels.cache.find((c) => c.type === ChannelType.GuildVoice && c.name.startsWith(NOM_SALON)) ?? null;
}

// Salon masqué pour @everyone, comme avant. Il est créé directement avec le bon compte.
function creerSalon(guild, nom) {
  return avecNouvelEssai(() => guild.channels.create({
    name: nom,
    type: ChannelType.GuildVoice,
    permissionOverwrites: [{ id: guild.id, deny: [PermissionFlagsBits.ViewChannel] }],
  }));
}

// Un passage, lancé chaque minute par ready.js. Deux passages ne se chevauchent pas pour un même serveur.
async function mettreAJourSalonEnLigne(guild, maintenantMs = Date.now()) {
  if (!guild?.id || enCours.has(guild.id)) return;
  enCours.add(guild.id);
  try {
    const dernier = dernierRechargement.get(guild.id) ?? null;
    if (dernier === null || maintenantMs - dernier >= RECHARGEMENT_MEMBRES_MS) {
      dernierRechargement.set(guild.id, maintenantMs);
      try {
        await avecNouvelEssai(() => guild.members.fetch({ withPresences: true }));
      } catch (erreur) {
        console.warn("[ONLINE] Rechargement des membres impossible, compte depuis le cache :", erreur?.message);
      }
    }

    const { enLigne, total } = compterMembres(guild);
    const nouveauNom = construireNom(enLigne, total);
    const salon = trouverSalon(guild);
    if (!salon) {
      await creerSalon(guild, nouveauNom);
      return;
    }
    const autorise = renommageAutorise({
      nomActuel: salon.name,
      nouveauNom,
      dernierMs: dernierRenommage.get(salon.id) ?? null,
      maintenantMs,
    });
    if (!autorise) return;
    dernierRenommage.set(salon.id, maintenantMs);
    await renommerSiChange(salon, nouveauNom);
  } catch (erreur) {
    if (estDelaiConnexion(erreur)) console.warn("[ONLINE] Timeout réseau — mise à jour reportée.");
    else console.error("[ONLINE] Erreur lors de la mise à jour du salon vocal :", erreur);
  } finally {
    enCours.delete(guild.id);
  }
}

module.exports = {
  mettreAJourSalonEnLigne,
  compterMembres,
  construireNom,
  renommageAutorise,
  NOM_SALON,
  CADENCE_RENOMMAGE_MS,
  RECHARGEMENT_MEMBRES_MS,
};
