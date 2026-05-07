FROM node:22-alpine

RUN apk add --no-cache tzdata dumb-init

ENV TZ=Europe/Istanbul
RUN ln -snf /usr/share/zoneinfo/$TZ /etc/localtime && echo $TZ > /etc/timezone

WORKDIR /app

COPY package*.json ./
RUN npm ci --only=production

COPY . .

EXPOSE 5001

ENTRYPOINT ["dumb-init", "--"]

CMD ["node", "/app/app.js"]
