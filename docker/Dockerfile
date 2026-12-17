FROM node:24.24.0-alpine AS dependencies

WORKDIR /data

# package-lock.json : npm ci installe exactement les versions verrouillées, pas les plus récentes
COPY package.json package-lock.json ./

RUN apk add --no-cache build-base python3 && \
    npm ci --omit=dev --no-audit --no-fund

FROM node:24.24.0-alpine

# Etiquette de l'image
LABEL maintainer="TBMPQF"
LABEL org.opencontainers.image.source=https://github.com/TBMPQF/TBM_CPU_V2
LABEL org.opencontainers.image.description="Image Docker pour lancer le bot discord TBM_CPU"

# Definition du repertoire de travail dans l'image docker
WORKDIR /data

# Installation des dépendances système nécessaires à l'exécution
RUN apk add --no-cache \
    ffmpeg \
    fontconfig \
    gawk \
    jq \
    python3 \
    su-exec \
    wget

COPY --from=dependencies /data/node_modules ./node_modules

# Copie des fichiers de l'application
COPY . .

# Installation des polices d'écritures
RUN mkdir -p /usr/share/fonts/truetype/noto && \
    for font in /data/utils/*.ttf; do cp "$font" /usr/share/fonts/truetype/noto/; done && \
    fc-cache -f -v

# Rendre executable les scripts de démarrage
RUN chmod +x ./docker/*.sh

# Démarrer le code avec le script d'entrée. Il démarre en root pour corriger les droits de /data, puis lance le bot
# sous l'utilisateur node (voir docker/entrypoint-docker.sh). Ne pas ajouter de USER : sans root au départ, il ne peut
# pas corriger les droits d'un volume créé par une ancienne version de l'image.
ENTRYPOINT ["./docker/entrypoint-docker.sh"]

# Expose le port pour le health check
EXPOSE 3000

# Déclation du volume pour les logs pour les conserver au reboot du conteneur
VOLUME [ "/data/logs" ]

# Ajout du health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3000/health || exit 1
