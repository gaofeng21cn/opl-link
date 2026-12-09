FROM node:22-trixie-slim AS build
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY scripts ./scripts
COPY src ./src
COPY vendor ./vendor
RUN npm run check && npm run build && npm prune --omit=dev --ignore-scripts

FROM coturn/coturn@sha256:0a3c026baaab092c79c9005823a72747bd09bf211071d537bb0865d95eae4638
ARG SOURCE_SHA
ARG SOURCE_REPOSITORY=https://github.com/gaofeng21cn/opl-link-ios
LABEL org.opencontainers.image.source=$SOURCE_REPOSITORY \
      org.opencontainers.image.revision=$SOURCE_SHA \
      io.opl.link.runtime-layout=relay_coturn_v1
WORKDIR /app
COPY --from=build /build/package.json /build/package-lock.json ./
COPY --from=build /build/node_modules ./node_modules
COPY --from=build /build/dist ./dist
COPY --from=build /usr/local/bin/node /usr/local/bin/node
# Copying removes upstream file capabilities. Both daemons can then run with
# no-new-privileges and an empty capability bounding set, without a runtime init.
USER root
RUN cp /usr/bin/turnserver /usr/local/bin/turnserver \
    && chmod 0555 /usr/local/bin/turnserver \
    && mkdir /data && chown 1000:1000 /data
USER 1000:1000
ENV PORT=8788 OPL_LINK_DATA_DIR=/data
EXPOSE 8788 3478/tcp 3478/udp 49160-49191/udp
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["node", "dist/container-health.mjs"]
ENTRYPOINT ["node", "dist/container.mjs"]
CMD []
