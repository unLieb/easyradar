# Login and receiver restart

*[Deutsch](login.de.md)*

Both are optional. Without these steps easyRADAR has no login.

## Login (OpenID Connect)

easyRADAR uses [oauth2-proxy](https://oauth2-proxy.github.io/oauth2-proxy/) for this. It is the OAuth client: it redirects to your provider, redeems the code and keeps the session. Every request to easyRADAR goes through it.

Requirement: easyRADAR is reachable over **HTTPS**, for example behind a reverse proxy that forwards to port 8087.

### 1. Register a client with your provider

Redirect URI: `https://radar.example.com/oauth2/callback`

Authelia example:

```yaml
identity_providers:
  oidc:
    claims_policies:
      with_email:
        id_token: ['email', 'email_verified', 'preferred_username']
    clients:
      - client_id: easyradar
        client_name: easyRADAR
        client_secret: '$pbkdf2-sha512$...'   # the hash, not the secret itself
        public: false
        authorization_policy: two_factor
        require_pkce: true
        pkce_challenge_method: S256
        claims_policy: with_email
        redirect_uris:
          - https://radar.example.com/oauth2/callback
        scopes: [openid, profile, email]
        response_types: [code]
        grant_types: [authorization_code]
        token_endpoint_auth_method: client_secret_basic
```

Generate secret and hash (restart Authelia afterwards):

```bash
docker exec authelia authelia crypto hash generate pbkdf2 --variant sha512 --random --random.length 64 --random.charset rfc3986
```

### 2. `auth.env` next to your compose file

```bash
OAUTH2_PROXY_OIDC_ISSUER_URL=https://auth.example.com
OAUTH2_PROXY_PROVIDER_DISPLAY_NAME=Authelia
OAUTH2_PROXY_CLIENT_ID=easyradar
OAUTH2_PROXY_CLIENT_SECRET=the-client-secret
OAUTH2_PROXY_COOKIE_SECRET=output-of-the-command-below
OAUTH2_PROXY_REDIRECT_URL=https://radar.example.com/oauth2/callback
# who may sign in: "*" = everyone your provider lets through
OAUTH2_PROXY_EMAIL_DOMAINS=*
```

Generate the cookie secret:

```bash
openssl rand -base64 32 | tr -- '+/' '-_'
```

### 3. Extend your compose file

```yaml
services:
  easyradar:
    # ... as before, but REMOVE its "ports:" block - only the login proxy may be reachable

  easyradar-auth:
    image: quay.io/oauth2-proxy/oauth2-proxy:v7.15.6
    container_name: easyradar-auth
    restart: unless-stopped
    depends_on:
      - easyradar
    ports:
      - 8087:4180
    env_file: auth.env
    environment:
      OAUTH2_PROXY_PROVIDER: oidc
      OAUTH2_PROXY_HTTP_ADDRESS: 0.0.0.0:4180
      OAUTH2_PROXY_UPSTREAMS: http://easyradar:80
      OAUTH2_PROXY_REVERSE_PROXY: "true"
      OAUTH2_PROXY_SCOPE: openid profile email
      OAUTH2_PROXY_CODE_CHALLENGE_METHOD: S256
      OAUTH2_PROXY_PASS_BASIC_AUTH: "false"
      # data requests get a 401 instead of a redirect once the session expired
      OAUTH2_PROXY_API_ROUTES: ^/(data|stats-api|external|geocode)/
      # icons and manifest are fetched without cookies (installable web app)
      OAUTH2_PROXY_SKIP_AUTH_ROUTES: GET=^/(manifest\.json|favicon-32\.png|icon-192\.png|icon-512\.png|apple-touch-icon\.png)$$
```

Then `docker compose up -d`. **The `ports:` block of `easyradar` has to go**, otherwise the page stays reachable without a login right next to it.

### 4. Sign-in page in the easyRADAR look (optional)

Without this step `oauth2-proxy` shows its default page. Copy the [login-page/](login-page/) folder next to your compose file and add to the `easyradar-auth` service:

```yaml
    volumes:
      - ./login-page:/login-page:ro
    environment:
      OAUTH2_PROXY_CUSTOM_TEMPLATES_DIR: /login-page
```

## "Restart receiver" button

Handy when the receiver shows "Offline", for example after the USB stick was unplugged. Only use it together with the login.

easyRADAR gets **no** access to Docker for this. The stats service only writes a file, and a systemd unit on the host then restarts exactly the `ultrafeeder` container.

1. Add to the `radar-stats` service:

```yaml
  radar-stats:
    environment:
      - RECEIVER_RESTART_TRIGGER=/data/restart/request
    volumes:
      - /opt/easyradar/restart:/data/restart
```

2. Copy the two files from [receiver-restart/](receiver-restart/), adjust the path inside and enable them:

```bash
sudo cp easyradar-receiver-restart.path easyradar-receiver-restart.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now easyradar-receiver-restart.path
```

The button shows up in the settings under "Account".
