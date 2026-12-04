# =============================================================================
# Stage 1: Compilación TypeScript
# =============================================================================
FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

COPY tsconfig.json ./
COPY src ./src

RUN npm run build

# =============================================================================
# Stage 2: Imagen de producción optimizada con FFmpeg (compatible con Dokploy)
# =============================================================================
FROM node:22-alpine AS runner

# Instalar FFmpeg (incluye ffprobe) con soporte libwebp y libopus
RUN apk add --no-cache ffmpeg

WORKDIR /app

ENV NODE_ENV=production
ENV AUTH_DIR=/app/auth_info
ENV TEMP_DIR=/app/tmp

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi \
    && npm cache clean --force

COPY --from=builder /app/dist ./dist

# Crear directorios persistentes y temporales con permisos para el usuario no-root `node`
RUN mkdir -p /app/auth_info /app/tmp \
    && chown -R node:node /app

USER node

VOLUME ["/app/auth_info"]

# Healthcheck para que Dokploy muestre el estado del servicio como Healthy
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "const fs=require('fs');const p='/app/tmp/.heartbeat';if(!fs.existsSync(p))process.exit(1);const age=Date.now()-fs.statSync(p).mtimeMs;process.exit(age<90000?0:1)"

CMD ["node", "dist/index.js"]
