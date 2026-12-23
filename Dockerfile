# =================================================
# Multi-stage Dockerfile for Open API Facturación SRI (NestJS)
# =================================================

# -----------------------------
# Stage 1: Build
# -----------------------------
FROM node:22-alpine AS builder

# Pin the package manager version used by the repository lockfile.
RUN corepack enable && corepack prepare pnpm@10.34.9 --activate

# Set working directory
WORKDIR /app

# Copy package files first (for caching)
COPY package.json pnpm-lock.yaml ./

# Install ALL dependencies (including devDependencies for build)
RUN pnpm install --frozen-lockfile

# Copy source code
COPY . .

# Build the application
RUN pnpm run build

# Remove devDependencies after build
RUN pnpm prune --prod

# -----------------------------
# Stage 2: Production
# -----------------------------
FROM node:22-alpine AS production

# Keep the runtime package manager aligned with the build stage.
RUN corepack enable && corepack prepare pnpm@10.34.9 --activate

# Set environment to production
ENV NODE_ENV=production
ENV TZ=America/Guayaquil

# Install tzdata for timezone support and su-exec for privilege dropping
RUN apk add --no-cache tzdata su-exec

# Set working directory
WORKDIR /app

# Copy package files
COPY --from=builder /app/package.json ./

# Copy production dependencies from builder
COPY --from=builder /app/node_modules ./node_modules

# Copy built application
COPY --from=builder /app/dist ./dist

# Create directories for volumes
RUN mkdir -p /data/templates /data/pdfs /data/certs /data/xmls \
    /data/pdfs/con_firma /data/pdfs/others /data/pdfs/documents /data/pdfs/images

# Create non-root user for least privilege (CWE-250, OWASP A05:2021)
RUN addgroup -g 1001 -S appgroup && \
    adduser -u 1001 -S appuser -G appgroup && \
    chown -R appuser:appgroup /app /data

# Copy entrypoint script (fixes bind-mount permissions then drops to appuser)
COPY docker-entrypoint.sh /app/docker-entrypoint.sh
RUN chmod +x /app/docker-entrypoint.sh

# Expose the application port
EXPOSE 3001

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3001/status || exit 1

# Entrypoint fixes volume permissions as root, then drops to appuser via su-exec
ENTRYPOINT ["/app/docker-entrypoint.sh"]
CMD ["node", "dist/main"]
