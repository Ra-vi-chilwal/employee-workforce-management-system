FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi
COPY . .
RUN npm run build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app /app
EXPOSE 4000
# Migrate, seed (idempotent), then start the API
CMD ["sh", "-c", "npm run db:migrate && npm run db:seed && node dist/server.js"]
