FROM nginx:alpine
COPY dist/ /usr/share/nginx/html/
RUN printf '%s\n' \
  'server {' \
  '  listen 80;' \
  '  server_name _;' \
  '  root /usr/share/nginx/html;' \
  '  index index.html;' \
  '  gzip on;' \
  '  gzip_min_length 1000;' \
  '  gzip_types text/plain text/css application/json application/javascript text/javascript image/svg+xml;' \
  '  location /admin/ {' \
  '    add_header Cache-Control "no-cache";' \
  '    try_files $uri $uri/index.html =404;' \
  '  }' \
  '  location / {' \
  '    try_files $uri $uri/index.html =404;' \
  '  }' \
  '}' > /etc/nginx/conf.d/default.conf
EXPOSE 80
