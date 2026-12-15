# Production single-service image: built SPA served by the backend (same origin).
# Used by Render (render.yaml) and any Docker host:  docker build -t cw . && docker run -p 5000:5000 --env-file backend/.env cw
FROM node:22-alpine AS frontend-build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend ./
# No VITE_API_URL at build time -> the SPA uses same-origin relative API calls.
RUN npm run build

FROM node:22-alpine AS backend-build
WORKDIR /app
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY backend ./
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV SERVE_FRONTEND=true
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY --from=backend-build /app/dist ./dist
COPY --from=frontend-build /app/dist ./public
EXPOSE 5000
CMD ["node", "dist/server.js"]
