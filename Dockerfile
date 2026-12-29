FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY server.js ./
COPY public ./public
ENV NODE_ENV=production PORT=80 DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 80
CMD ["node", "server.js"]
