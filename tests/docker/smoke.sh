#!/bin/sh
# Test de fumée de l'image Docker, lancé par tests.yml avant toute publication de l'image.
# Usage : sh tests/docker/smoke.sh <image>
#
# 1. Un volume de logs créé par une ancienne version de l'image (appartenant à root) doit rester utilisable.
# 2. Le vrai entrypoint doit démarrer sans root : le bot est remplacé par faux-node.sh, qui ne se connecte pas à Discord.
set -eu

IMAGE="$1"
DOSSIER="$(cd "$(dirname "$0")" && pwd)"
VOLUME="tbm-smoke-$$"

nettoyer() {
  docker volume rm -f "$VOLUME" >/dev/null 2>&1 || true
}
trap nettoyer EXIT

docker volume create "$VOLUME" >/dev/null

echo "Volume de logs créé par une ancienne version de l'image (root)..."
docker run --rm --user root -v "$VOLUME:/data/logs" --entrypoint sh "$IMAGE" -c 'touch /data/logs/ancien.log'

echo "Démarrage avec le vrai entrypoint..."
docker run --rm \
  -v "$VOLUME:/data/logs" \
  -v "$DOSSIER/faux-node.sh:/usr/local/bin/node:ro" \
  "$IMAGE" || {
  echo "ERREUR : le conteneur s'est arrêté avec une erreur"
  exit 1
}

# Le bilan est relu dans le volume, par un second conteneur.
BILAN=$(docker run --rm -v "$VOLUME:/data/logs" --entrypoint cat "$IMAGE" /data/logs/smoke.txt)
echo "Bilan :"
echo "$BILAN"

for attendu in "uid=1000" "data=ok" "logs=ok"; do
  if ! echo "$BILAN" | grep -qx "$attendu"; then
    echo "ERREUR : « $attendu » absent du bilan (le bot ne tourne pas sous node, ou ne peut pas écrire)"
    exit 1
  fi
done

echo "Test de fumée réussi : le bot tourne sous node (uid 1000) et peut écrire dans /data et dans le volume de logs"
