#!/bin/sh
# Remplace le binaire node dans le test de fumée (tests/docker/smoke.sh) : le bot n'est pas lancé, on vérifie seulement
# le compte utilisé et les droits d'écriture dans /data et dans le volume de logs.
# Le bilan est écrit dans le volume de logs, et non sur la sortie standard : l'entrypoint la redirige vers awk et tee,
# qui peuvent encore écrire après la fin du conteneur.
{
  echo "uid=$(id -u)"
  if echo ok > /data/smoke-ecriture.txt 2>/dev/null; then
    echo "data=ok"
    rm -f /data/smoke-ecriture.txt
  else
    echo "data=KO"
  fi
  if echo ok > /data/logs/smoke-ecriture.txt 2>/dev/null; then
    echo "logs=ok"
    rm -f /data/logs/smoke-ecriture.txt
  else
    echo "logs=KO"
  fi
} > /data/logs/smoke.txt
