# --- build stage: compile the React + TypeScript app with Vite ---------------
FROM node:22-alpine AS build
WORKDIR /app
# Mirror + offline-friendly registry settings.
COPY .npmrc package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
# Tests are excluded from the image, so run only the production build here.
RUN npm run build

# --- runtime stage: static file server ---------------------------------------
FROM nginx:1.27-alpine
# Take the compiled site from the build stage (dist is .dockerignore'd in the
# build context, so it can only come from the earlier stage).
COPY --from=build /app/dist /usr/share/nginx/html
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
HEALTHCHECK --interval=15s --timeout=5s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
CMD ["nginx", "-g", "daemon off;"]
