FROM node:22-alpine AS ui-build
WORKDIR /workspace/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build:manager

FROM node:22-alpine
RUN apk add --no-cache bash ca-certificates curl docker-cli docker-cli-compose git openssh-client
WORKDIR /manager
COPY backend/package*.json ./
RUN npm ci --omit=dev && npm pkg set type=commonjs && npm cache clean --force
COPY deploy/manager/server.js ./server.js
COPY deploy/manager/update-manager.sh ./update-manager.sh
COPY deploy/manage.sh ./manage.sh
COPY --from=ui-build /workspace/frontend/dist-manager ./public
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "server.js"]
