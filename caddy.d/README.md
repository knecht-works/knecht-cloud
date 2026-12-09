# caddy.d

Caddy loads every `*.caddy` file in this folder after Knecht's own `Caddyfile`.
The folder is outside git (only this README is tracked), so updates keep what
you put here. Secrets for these files go in `caddy.d/caddy.env`, which only the
caddy container reads.

## Wildcard certificate for the previews

By default every preview host (`104.preview.example.com`,
`cp-site--104.preview.example.com`, ...) gets its own Let's Encrypt
certificate on its first visit. Let's Encrypt issues at most 50 new
certificates per registered domain and week, so an install with many sessions
runs out, and new previews then hang until a slot frees up.

One wildcard certificate for `*.preview.<KNECHT_BASE_DOMAIN>` covers every
preview host. Let's Encrypt issues wildcards only through a DNS challenge, so
Caddy needs the module of your DNS provider and an API token for it. With
Cloudflare:

1. Build a Caddy image with the module, on the server:

   ```sh
   cd /opt/knecht
   printf 'FROM caddy:2-builder AS build\nRUN xcaddy build --with github.com/caddy-dns/cloudflare\nFROM caddy:2-alpine\nCOPY --from=build /usr/bin/caddy /usr/bin/caddy\n' \
     | sudo docker build -t knecht-caddy-cloudflare -
   ```

2. Create a Cloudflare API token from the "Edit zone DNS" template, limited to
   your zone, and store it:

   ```sh
   echo 'CLOUDFLARE_API_TOKEN=<token>' | sudo tee caddy.d/caddy.env >/dev/null
   sudo chmod 600 caddy.d/caddy.env
   ```

3. Add the site block as `caddy.d/wildcard.caddy`:

   ```
   *.preview.{$KNECHT_BASE_DOMAIN} {
   	tls {
   		dns cloudflare {env.CLOUDFLARE_API_TOKEN}
   	}
   	reverse_proxy knecht:3000
   }
   ```

4. Point Knecht at the image and restart Caddy. The image exists only on this
   server, so updates must not try to pull it:

   ```sh
   printf 'KNECHT_CADDY_IMAGE=knecht-caddy-cloudflare\nKNECHT_CADDY_PULL_POLICY=never\n' | sudo tee -a .env >/dev/null
   sudo docker compose up -d caddy
   ```

   Updates then leave Caddy as it is; run step 1 again to get a newer Caddy.

Other providers work the same way with their module from
[caddy-dns](https://github.com/caddy-dns) and its `dns` line. Certificates
issued before stay in the `caddy-data` volume and are simply no longer used.
If Caddy does not come back up, `sudo docker compose logs caddy` names the
problem; a stock `caddy:2-alpine` with this file reports
`module not registered: dns.providers.cloudflare`.
