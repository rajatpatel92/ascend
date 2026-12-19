# Deploying the Hardened Ascend Public Demo (`ascend-demo.air0.net`)

This deployment runs Ascend in **zero-egress Demo Mode** (`DEMO_MODE=true`) with:
- Pre-cached multi-currency sample data (CAD, USD, INR, Crypto, ETF X-Ray look-through, AMFI MF, 10:1 NVDA split, 5Y history & 15m intraday synthesis) — **zero outbound requests** to Yahoo Finance, AMFI, ULIP, or ETF issuers.
- Shared `EDITOR` account displayed on `/login` (`demo` / configurable password). User management, cron endpoints, sync logs, `MCP_API_KEY`, and `CRON_SECRET` are hard-blocked (`403`).
- Automatic **hourly atomic database reset** (`DEMO_RESET_INTERVAL_HOURS=1`) with immediate in-memory cache invalidation and deterministic user UUIDs (sessions stay valid across resets).
- Hardened Docker runtime (`read_only: true`, `cap_drop: ALL`, `no-new-privileges`, UID `1001`, CPU/RAM/PID limits, ephemeral `tmpfs` PostgreSQL on an `internal: true` network).

---

## 1. Quick Start on OCI Host

```bash
cp deploy/demo/env.demo.example deploy/demo/.env.demo
# Generate strong secrets:
#   openssl rand -hex 24    -> POSTGRES_PASSWORD
#   openssl rand -base64 32 -> NEXTAUTH_SECRET
nano deploy/demo/.env.demo

# Ensure the shared external Traefik network exists
docker network inspect traefik >/dev/null 2>&1 || docker network create traefik

# Launch the demo stack
docker compose \
  -f deploy/demo/docker-compose.demo.yml \
  --env-file deploy/demo/.env.demo \
  up -d
```

Verify startup logs:
```bash
docker logs -f ascend-demo-app
# Expect:
#   [Seed] DEMO_MODE=true detected; running idempotent demo seed...
#   [DemoSeed] Reset complete: ... activities, 12 investments, ... market cache rows.
#   [Instrumentation] DEMO_MODE=true: external market sync disabled; scheduling DB reset (0 * * * *).
```

---

## 2. Cloudflare Tunnel (`cloudflared`) Routing

Because `cloudflared` connects outbound from your OCI host, **no inbound ports (80/443) need to be opened on OCI** for `ascend-demo.air0.net`.

1. In **Cloudflare Zero Trust → Networks → Tunnels → Your Tunnel → Public Hostname**:
   - **Subdomain**: `ascend-demo`
   - **Domain**: `air0.net`
   - **Service Type**: `HTTP` (or `HTTPS` if your Traefik entrypoint terminates TLS)
   - **URL**: `http://traefik:80` (if `cloudflared` shares the `traefik` Docker network; update `entrypoints=web` in `docker-compose.demo.yml` to `websecure` + TLS labels if using HTTPS)
2. Ensure Cloudflare SSL/TLS mode for `air0.net` is **Full (Strict)**.
3. Ensure **Bot Fight Mode** is enabled under **Security → Bots**.

---

## 3. Cloudflare Free-Tier WAF & Rate Limiting

1. **Rate Limiting Rule** (1 rule included on Free plan — **Security → WAF → Rate limiting rules**):
   - Expression:
     ```
     (http.host eq "ascend-demo.air0.net" and http.request.method eq "POST" and http.request.uri.path contains "/api/auth/callback/credentials")
     ```
   - Characteristics: `IP`
   - Rate: `10` requests per `10 seconds`
   - Action: `Block` for `60 seconds`
2. **Custom WAF Rule** (**Security → WAF → Custom rules**):
   - Block cron & log paths at the edge:
     ```
     (http.host eq "ascend-demo.air0.net" and (starts_with(http.request.uri.path, "/api/cron") or starts_with(http.request.uri.path, "/api/market-data/logs")))
     ```
     Action: `Block`
   - (Optional) Managed Challenge on suspicious threat score for `/login` and `/api/*`.

---

## 4. Traefik `forwardedHeaders.trustedIPs` (Anti-Spoofing)

Configure Traefik's `web` entrypoint so it **only** trusts forwarded headers from **`cloudflared`'s exact container IP** (NOT an entire `/16` Docker subnet shared with untrusted sibling containers). Because `TRUST_CF_HEADERS=true` tells the app to trust `CF-Connecting-IP`, anything that can reach Traefik from a trusted IP or reach `ascend-demo-app:3000` directly could spoof rate-limit keys.

```yaml
entryPoints:
  web:
    address: ":80"
    forwardedHeaders:
      trustedIPs:
        - "172.18.0.10/32" # Replace with cloudflared's exact static IP (avoid trusting a whole shared /16)
```

Check `cloudflared`'s IP with:
```bash
docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' cloudflared
```

> **Note:** For strongest blast-radius containment, attach `ascend-demo-app` and `traefik` to a **dedicated** external bridge network (e.g. `traefik-demo`) so sibling public containers on `traefik` cannot even reach `http://ascend-demo-app:3000` directly (update `traefik.docker.network` and `networks:` in `docker-compose.demo.yml` accordingly). Also ensure `NEXTAUTH_URL=https://ascend-demo.air0.net` and `AUTH_TRUST_HOST=true` stay set so Secure cookies and redirects work properly.
>
> **Traefik v2 vs v3:** `docker-compose.demo.yml` uses Traefik v3's `ipallowlist` middleware label for `ascend-demo-deny`. If you run Traefik v2, rename `ipallowlist` to `ipwhitelist`. The `buffering.disableresponsebuffer` option is commented out because it only exists in Traefik ≥ 3.8.0.

---

## 5. OCI Host Hardening & Blast-Radius Containment

1. **Enforce IMDSv2 Only on OCI**:
   - OCI Console → **Compute → Instances → `<your-vm>` → Instance Details → Instance Metadata Service → Edit → Version 2 only**.
   - Blocks legacy SSRF GET access to `169.254.169.254`.
2. **Restrict Ingress, Sibling Lateral Movement, and All External Egress via `DOCKER-USER` (`iptables` + `ip6tables`)**:
   In Option A, `ascend-demo-app` needs **zero** outbound internet access and **zero** access to sibling containers — only inbound port `3000` from Traefik and outbound port `5432` to `ascend-demo-db` (over the `internal: true` bridge):
   ```bash
   DEMO_IP=$(docker inspect -f '{{(index .NetworkSettings.Networks "traefik").IPAddress}}' ascend-demo-app)
   DEMO_INTERNAL_IP=$(docker inspect -f '{{(index .NetworkSettings.Networks "ascend-demo_ascend-demo-internal").IPAddress}}' ascend-demo-app)
   TRAEFIK_IP=$(docker inspect -f '{{(index .NetworkSettings.Networks "traefik").IPAddress}}' traefik)
   DB_IP=$(docker inspect -f '{{(index .NetworkSettings.Networks "ascend-demo_ascend-demo-internal").IPAddress}}' ascend-demo-db)

   # 1. Block OCI metadata service from all Docker containers
   sudo iptables -I DOCKER-USER -d 169.254.169.254/32 -j DROP

   # 2. Only allow Traefik to connect inbound to ascend-demo-app:3000
   sudo iptables -I DOCKER-USER -d "$DEMO_IP" -p tcp --dport 3000 ! -s "$TRAEFIK_IP" -j DROP

   # 3. Block ALL new outbound IPv4 traffic from ascend-demo-app (internet AND sibling RFC1918 containers),
   #    allowing only Postgres connections over the internal bridge to ascend-demo-db:5432
   sudo iptables -I DOCKER-USER -s "$DEMO_IP" -m conntrack --ctstate NEW -j DROP
   sudo iptables -I DOCKER-USER -s "$DEMO_INTERNAL_IP" -d "$DB_IP" -p tcp --dport 5432 -m conntrack --ctstate NEW -j ACCEPT

   # 4. Block IPv6 outbound egress if IPv6 is enabled on Docker networks
   DEMO_IP6=$(docker inspect -f '{{(index .NetworkSettings.Networks "traefik").GlobalIPv6Address}}' ascend-demo-app)
   if [ -n "$DEMO_IP6" ]; then
     sudo ip6tables -I DOCKER-USER -s "$DEMO_IP6" -m conntrack --ctstate NEW -j DROP
   fi
   ```
   *(Make rules persistent via `iptables-persistent` / `netfilter-persistent` or re-apply from a systemd unit on container recreate. Adjust the internal network name if your Compose project name differs.)*
3. **Database Disk-Fill Protection**:
   - By default `ascend-demo-db` stores PostgreSQL data in a bounded `192m` `tmpfs` mount (with `mem_limit: 768m` headroom for `shared_buffers=64MB`, `max_connections=25`, `work_mem=2MB`, `min_wal_size=32MB`, `max_wal_size=64MB`) — zero disk wear and impossible to fill the OCI boot volume. If you need to free RAM, replace `tmpfs: /var/lib/postgresql/data` with a named Docker volume on a size-limited filesystem.
4. **Confirm Zero Outbound Traffic**:
   - Verify no outbound calls occur by loading Dashboard, Activities, Allocation X-Ray, World Map, Evolution, Comparison, FIRE, Rebalancer, and Settings after startup and checking `docker logs ascend-demo-app` (no Yahoo/AMFI/issuer fetches).
