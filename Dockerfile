# Edge image: the production build served by nginx. Static; listens on port 80.
#   docker build --build-arg GIT_SHA=$(git rev-parse HEAD) -t vtt-transcribe-web:edge .
FROM node:22-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# The build has no .git: the SHA arrives as a build arg and is written to dist/version.json.
ARG GIT_SHA=0000000
ENV GIT_SHA=$GIT_SHA
RUN npm run build

FROM nginx:1.27-alpine@sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1/version.json >/dev/null || exit 1
