# Anmeldung und Empfänger-Neustart

*[English](login.md)*

Beides ist optional. Ohne diese Schritte hat easyRADAR keine Anmeldung.

## Anmeldung (OpenID Connect)

easyRADAR nutzt dafür [oauth2-proxy](https://oauth2-proxy.github.io/oauth2-proxy/). Er ist der OAuth-Client: Er leitet zum Anbieter weiter, löst den Code ein und führt die Sitzung. Jede Anfrage an easyRADAR läuft durch ihn.

Voraussetzung: easyRADAR ist über **HTTPS** erreichbar, zum Beispiel hinter einem Reverse-Proxy, der auf Port 8087 weiterleitet.

### 1. Client beim Anbieter anlegen

Redirect-Adresse: `https://radar.example.com/oauth2/callback`

Beispiel Authelia:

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

Secret und Hash erzeugen (Authelia danach neu starten):

```bash
docker exec authelia authelia crypto hash generate pbkdf2 --variant sha512 --random --random.length 64 --random.charset rfc3986
```

### 2. `auth.env` neben der compose-Datei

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

Cookie-Secret erzeugen:

```bash
openssl rand -base64 32 | tr -- '+/' '-_'
```

### 3. Compose ergänzen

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

Dann `docker compose up -d`. **Der `ports:`-Block von `easyradar` muss weg**, sonst bleibt die Seite daneben ohne Anmeldung erreichbar.

### 4. Anmeldeseite im easyRADAR-Look (optional)

Ohne diesen Schritt zeigt `oauth2-proxy` seine Standardseite. Den Ordner [login-page/](login-page/) neben die compose-Datei kopieren und beim Dienst `easyradar-auth` ergänzen:

```yaml
    volumes:
      - ./login-page:/login-page:ro
    environment:
      OAUTH2_PROXY_CUSTOM_TEMPLATES_DIR: /login-page
```

## Knopf "Empfänger neu starten"

Nützlich, wenn der Empfänger "Offline" zeigt, etwa nachdem der USB-Stick gezogen war. Nur zusammen mit der Anmeldung verwenden.

easyRADAR bekommt dafür **keinen** Zugriff auf Docker. Der Stats-Dienst legt nur eine Datei ab, und eine systemd-Einheit auf dem Host startet daraufhin genau den Container `ultrafeeder` neu.

1. Beim `radar-stats`-Dienst ergänzen:

```yaml
  radar-stats:
    environment:
      - RECEIVER_RESTART_TRIGGER=/data/restart/request
    volumes:
      - /opt/easyradar/restart:/data/restart
```

2. Die beiden Dateien aus [receiver-restart/](receiver-restart/) kopieren, den Pfad darin anpassen und aktivieren:

```bash
sudo cp easyradar-receiver-restart.path easyradar-receiver-restart.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now easyradar-receiver-restart.path
```

Der Knopf erscheint in den Einstellungen unter "Konto".
