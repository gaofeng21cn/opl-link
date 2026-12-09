FROM node:24-slim AS build
ARG OPL_BUILD_ID=""
ENV OPL_BUILD_ID=${OPL_BUILD_ID}
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY index.html tsconfig.json tsconfig.server.json vite.config.ts ./
COPY public ./public
COPY src ./src
COPY server ./server
RUN npm run build

FROM node:24-slim
ARG OPL_BUILD_ID=""
ENV NODE_ENV=production PORT=8080 OPL_BUILD_ID=${OPL_BUILD_ID}
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./package.json
RUN chmod -R a+rX /app/dist /app/package.json
USER 1000:1000
EXPOSE 8080
CMD ["node", "dist/server/index.js"]
