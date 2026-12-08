FROM node:22-alpine AS build
WORKDIR /app
COPY apps/api/package*.json ./apps/api/
COPY apps/web/package*.json ./apps/web/
RUN cd apps/api && npm install
RUN cd apps/web && npm install
COPY apps ./apps
RUN cd apps/web && npm run build
RUN cd apps/api && npx prisma generate

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/apps/api ./apps/api
COPY --from=build /app/apps/web/dist ./apps/web/dist
WORKDIR /app/apps/api
EXPOSE 3000
CMD ["sh", "-c", "npx prisma db push && node src/server.js"]
