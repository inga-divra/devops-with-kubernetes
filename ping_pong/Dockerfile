FROM node:22-alpine

WORKDIR /app

# Install only the dependencies (pg) from the lock file
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY index.js .

CMD ["node", "index.js"]
