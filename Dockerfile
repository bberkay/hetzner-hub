# No dependencies: the server only uses Node's standard library.
FROM node:24-alpine AS release
ENV NODE_ENV=production
WORKDIR /app

COPY package.json ./
COPY src ./src
COPY public ./public

# config/ (apps.json with every app's login) is mounted read-only as a volume
# and never baked into the image.
USER node

# The app binds to 127.0.0.1 by default; inside the container it must listen
# on all interfaces. docker-compose.yml only publishes the port on loopback.
ENV HOST=0.0.0.0 \
    PORT=3300
EXPOSE 3300
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:3300/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.js"]
