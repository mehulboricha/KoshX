FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci

FROM node:22-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ARG KOSHX_BACKEND_URL=http://backend:8002
ENV KOSHX_BACKEND_URL=${KOSHX_BACKEND_URL}
RUN npm run build

FROM node:22-alpine AS runner
LABEL org.opencontainers.image.source="https://github.com/mehulboricha/KoshX" \
      org.opencontainers.image.description="KoshX Frontend PWA — Self-hosted Indian Family Wealth, Investment & Tax OS" \
      org.opencontainers.image.licenses="MIT"
WORKDIR /app
ENV NODE_ENV=production \
    NODE_OPTIONS="--max-old-space-size=384" \
    UV_THREADPOOL_SIZE=4 \
    HOSTNAME=0.0.0.0 \
    PORT=8001 \
    TZ=Asia/Kolkata

COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static

EXPOSE 8001

CMD ["sh", "-c", "HOSTNAME=0.0.0.0 exec node server.js"]
