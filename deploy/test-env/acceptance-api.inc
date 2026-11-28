# Local substitute for the tunnel. The host port may vary; the API uses 3011.
listen 8080 default_server;
if ($host != 127.0.0.1) { return 404; }

location ^~ /api/v2/ {
    proxy_set_header Host $http_host;
    proxy_set_header CF-Connecting-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_pass http://api:3011;
}

# Match the tunnel: without this, the prefix above answers /api/v2 with a 301.
location = /api/v2 { return 404; }
location ~ ^/api(/|$) { return 404; }
