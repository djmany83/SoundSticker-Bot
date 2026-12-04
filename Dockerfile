# =============================================================================
# Stage 1: Compilación TypeScript
# =============================================================================
FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src

RUN npm run build

# =============================================================================
# Stage 2: Imagen de producción optimizada con FFmpeg
# =============================================================================
FROM node:22-alpine AS runner

# Instalar FFmpeg (incluye ffprobe) con soporte libwebp y libopus
RUN apk add --no-cache ffmpeg

WORKDIR /app

ENV NODE_ENV=production
ENV AUTH_DIR=/app/auth_info
ENV TEMP_DIR=/app/tmp

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist

# Crear directorios persistentes y temporales con permisos para el usuario no-root `node`
RUN mkdir -p /app/auth_info /app/tmp \
    && chown -R node:node /app

USER node

VOLUME ["/app/auth_info"]

CMD ["node", "dist/index.js"]
