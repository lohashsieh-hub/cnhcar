FROM node:22-alpine

RUN apk add --no-cache tzdata
ENV NODE_ENV=production
ENV TZ=Asia/Taipei
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY scripts ./scripts

USER node
EXPOSE 4000
CMD ["node", "src/server.js"]
