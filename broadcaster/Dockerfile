FROM node:22-alpine

WORKDIR /app

# Install only the dependencies (the NATS client) from the lock file
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# index.js is the broadcaster; receiver.js is the test receiver (exercise 4.6),
# started from the same image with "node receiver.js"
COPY index.js receiver.js ./

# The app needs no root rights
USER node

CMD ["node", "index.js"]
