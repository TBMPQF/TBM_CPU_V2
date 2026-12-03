// Commit du code en cours d'exécution : lu dans build-info.json (image Docker, généré par le workflow)
// ou demandé à git quand le bot tourne en local.
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const RACINE = path.join(__dirname, "..");

function lireCommit() {
  try {
    const { sha } = JSON.parse(fs.readFileSync(path.join(RACINE, "build-info.json"), "utf8"));
    if (sha) return sha.slice(0, 7);
  } catch {
    // Pas de build-info.json : on demande le commit à git.
  }
  try {
    return execSync("git rev-parse --short=7 HEAD", { cwd: RACINE, stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim() || "inconnu";
  } catch {
    return "inconnu";
  }
}

const COMMIT = lireCommit();

module.exports = { COMMIT };
