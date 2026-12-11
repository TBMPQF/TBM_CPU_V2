"use strict";
// Carte de bienvenue : image PNG de 1000 × 400 avec l'avatar du membre, son nom et le nom du serveur.
// Rendue avec @napi-rs/canvas, comme la carte du daily. L'avatar est facultatif : sans lui, un disque uni est dessiné.
const { createCanvas, loadImage } = require("@napi-rs/canvas");

const LARGEUR = 1000;
const HAUTEUR = 400;
const COULEUR_ACCENT = "#b3c7ff";
const POLICE = "FalconMath, Inter, Segoe UI, Arial, sans-serif";
const CENTRE_AVATAR = { x: 230, y: 200 };
const RAYON_AVATAR = 110;
const MARGE_TEXTE = 420;
const LARGEUR_TEXTE = LARGEUR - MARGE_TEXTE - 50;

// Tronque le texte avec « … » pour qu'il tienne sur la largeur donnée.
function tenirSurUneLigne(ctx, texte, largeurMax) {
  if (ctx.measureText(texte).width <= largeurMax) return texte;
  let court = texte;
  while (court.length > 1 && ctx.measureText(`${court}…`).width > largeurMax) court = court.slice(0, -1);
  return `${court.trimEnd()}…`;
}

// Pseudo : police réduite si besoin, puis tronqué si même la plus petite taille ne suffit pas.
function ecrirePseudo(ctx, pseudo) {
  let taille = 64;
  ctx.font = `800 ${taille}px ${POLICE}`;
  while (ctx.measureText(pseudo).width > LARGEUR_TEXTE && taille > 40) {
    taille -= 6;
    ctx.font = `800 ${taille}px ${POLICE}`;
  }
  ctx.fillText(tenirSurUneLigne(ctx, pseudo, LARGEUR_TEXTE), MARGE_TEXTE, 215);
}

// Avatar : adresse, image déjà chargée ou null. Un avatar qui ne se charge pas n'empêche pas la carte.
async function chargerAvatar(avatar) {
  if (!avatar) return null;
  return loadImage(avatar).catch(() => null);
}

// « 1er », « 42e », « 1 234e » : rang du membre sur le serveur (espace fixe, sans dépendre de l'ICU du système).
function rang(numero) {
  const n = Number(numero);
  if (n === 1) return "1er";
  return `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ")}e`;
}

async function dessinerCarteBienvenue({ pseudo, nomServeur, numeroMembre, avatar = null }) {
  const canvas = createCanvas(LARGEUR, HAUTEUR);
  const ctx = canvas.getContext("2d");

  const fond = ctx.createLinearGradient(0, 0, LARGEUR, HAUTEUR);
  fond.addColorStop(0, "#0d1426");
  fond.addColorStop(1, "#1d2a4d");
  ctx.fillStyle = fond;
  ctx.fillRect(0, 0, LARGEUR, HAUTEUR);

  // Liseré, puis avatar découpé en disque (disque uni si l'avatar manque)
  const { x, y } = CENTRE_AVATAR;
  ctx.beginPath();
  ctx.arc(x, y, RAYON_AVATAR + 8, 0, Math.PI * 2);
  ctx.fillStyle = COULEUR_ACCENT;
  ctx.fill();

  const image = await chargerAvatar(avatar);
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, RAYON_AVATAR, 0, Math.PI * 2);
  ctx.clip();
  if (image) {
    ctx.drawImage(image, x - RAYON_AVATAR, y - RAYON_AVATAR, RAYON_AVATAR * 2, RAYON_AVATAR * 2);
  } else {
    ctx.fillStyle = "#2a3a66";
    ctx.fillRect(x - RAYON_AVATAR, y - RAYON_AVATAR, RAYON_AVATAR * 2, RAYON_AVATAR * 2);
  }
  ctx.restore();

  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = COULEUR_ACCENT;
  ctx.font = `600 26px ${POLICE}`;
  ctx.fillText("NOUVELLE ÉTOILE", MARGE_TEXTE, 130);

  ctx.fillStyle = "#ffffff";
  ecrirePseudo(ctx, String(pseudo ?? ""));

  ctx.fillStyle = "#cfd8ff";
  ctx.font = `500 30px ${POLICE}`;
  ctx.fillText(tenirSurUneLigne(ctx, `Bienvenue sur ${nomServeur ?? "le serveur"}`, LARGEUR_TEXTE), MARGE_TEXTE, 275);

  if (numeroMembre) {
    ctx.fillStyle = COULEUR_ACCENT;
    ctx.font = `500 24px ${POLICE}`;
    ctx.fillText(`Tu es le ${rang(numeroMembre)} membre`, MARGE_TEXTE, 330);
  }

  return canvas.toBuffer("image/png");
}

module.exports = { dessinerCarteBienvenue, rang };
