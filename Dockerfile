FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev
COPY server ./server
COPY public ./public
RUN mkdir -p /app/data/uploads
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "server/index.js"]
