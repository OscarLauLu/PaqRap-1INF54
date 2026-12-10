FROM node:20-alpine AS build

# Instalar pnpm y librerías de compatibilidad glibc para binarios nativos en Alpine
RUN apk add --no-cache libc6-compat && npm install -g pnpm

WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN pnpm install
COPY . .
RUN pnpm build

# Se publican solo los archivos compilados. El servidor de desarrollo de Vite NUNCA debe quedar
# expuesto a internet: permite ejecutar código en el servidor.
FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 5173
