FROM node:22-alpine AS builder
WORKDIR /repo
COPY apps/cloud-api/package.json ./apps/cloud-api/package.json
COPY apps/cloud-api/tsconfig.json ./apps/cloud-api/tsconfig.json
RUN cd apps/cloud-api && npm install
COPY src/core ./src/core
COPY apps/cloud-api/src ./apps/cloud-api/src
COPY apps/cloud-api/migrations ./apps/cloud-api/migrations
RUN cd apps/cloud-api && npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /repo/apps/cloud-api/package.json ./package.json
COPY --from=builder /repo/apps/cloud-api/node_modules ./node_modules
COPY --from=builder /repo/apps/cloud-api/dist ./dist
COPY --from=builder /repo/apps/cloud-api/migrations ./migrations
EXPOSE 8787
CMD ["node", "dist/apps/cloud-api/src/server.js"]
