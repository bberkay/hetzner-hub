#!/usr/bin/env bash
set -euo pipefail

# ─────────────────────────────────────────────
# hetzner-hub - Unified Setup
# Usage: ./setup.sh [--env dev|prod] [--full]
# ─────────────────────────────────────────────

BLUE='\033[1;34m'
GREEN='\033[1;32m'
YELLOW='\033[1;33m'
CYAN='\033[1;36m'
RED='\033[1;31m'
NC='\033[0m'

ENV="dev"
REBUILD=false

while [[ $# -gt 0 ]]; do
    case "$1" in
        --env)
            ENV="${2:-}"
            if [[ "$ENV" != "dev" && "$ENV" != "prod" ]]; then
                echo -e "${RED}[ERROR]${NC} Invalid --env value: '$ENV'. Must be 'dev' or 'prod'."
                exit 1
            fi
            shift 2
            ;;
        --full)
            REBUILD=true
            shift
            ;;
        -h|--help)
            echo "Usage: $0 [--env dev|prod] [--full]"
            echo ""
            echo "  --env dev    Local run on http://localhost:\${PORT:-3300} (default, no .env needed)"
            echo "  --env prod   Production: reads .env.prod, configures nginx + SSL"
            echo "  --full       Rebuild the image without Docker's layer cache"
            exit 0
            ;;
        *)
            echo -e "${RED}[ERROR]${NC} Unknown argument: '$1'"
            exit 1
            ;;
    esac
done

echo -e "${BLUE}[hetzner-hub]${NC} Environment: ${GREEN}${ENV}${NC}"

# prod reads .env.prod; dev reads .env if present. Every `docker compose` call
# passes --env-file so project name / ${...} interpolation stay consistent.
ENV_FILE=".env"
[[ "$ENV" == "prod" ]] && ENV_FILE=".env.prod"

COMPOSE=(docker compose)
[[ -f "$ENV_FILE" ]] && COMPOSE+=(--env-file "$ENV_FILE")

read_env_value() {
    local key="${1:-}"
    local value
    # Supports simple KEY=value and double-quoted values.
    value=$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true)
    value="${value#\"}"
    value="${value%\"}"
    printf '%s' "$value"
}

# 1. Pre-Flight Checks
if [[ "$ENV" == "prod" ]]; then
    if [[ ! -f "$ENV_FILE" ]]; then
        echo -e "${RED}[ERROR]${NC} No $ENV_FILE file found (copy .env.prod.example)."
        exit 1
    fi

    HTTP_BASIC_AUTH_USERNAME=$(read_env_value "HTTP_BASIC_AUTH_USERNAME")
    HTTP_BASIC_AUTH_PASSWORD=$(read_env_value "HTTP_BASIC_AUTH_PASSWORD")

    if [[ -z "$HTTP_BASIC_AUTH_USERNAME" || -z "$HTTP_BASIC_AUTH_PASSWORD" ]]; then
        echo -e "${RED}[ERROR]${NC} HTTP_BASIC_AUTH_USERNAME and HTTP_BASIC_AUTH_PASSWORD must be set in $ENV_FILE."
        exit 1
    fi
    if [[ "$HTTP_BASIC_AUTH_USERNAME" == *:* || "$HTTP_BASIC_AUTH_USERNAME" == *$'\n'* || "$HTTP_BASIC_AUTH_USERNAME" == *$'\r'* ]]; then
        echo -e "${RED}[ERROR]${NC} HTTP_BASIC_AUTH_USERNAME cannot contain ':', newline, or carriage return characters."
        exit 1
    fi
    if [[ "$HTTP_BASIC_AUTH_PASSWORD" == *$'\n'* || "$HTTP_BASIC_AUTH_PASSWORD" == *$'\r'* ]]; then
        echo -e "${RED}[ERROR]${NC} HTTP_BASIC_AUTH_PASSWORD cannot contain newline or carriage return characters."
        exit 1
    fi
    if [[ "$HTTP_BASIC_AUTH_PASSWORD" == "CHANGE_ME" ]]; then
        echo -e "${RED}[ERROR]${NC} Set a real HTTP_BASIC_AUTH_PASSWORD in $ENV_FILE."
        exit 1
    fi

    # The app protects every page with these (see docker-compose.yml).
    # Exported values win over compose's own --env-file parsing, which would
    # expand a '$' inside the password.
    export HTTP_BASIC_AUTH_USERNAME HTTP_BASIC_AUTH_PASSWORD
else
    # Local runs bind to loopback with no reverse proxy in front. Keep the
    # hub usable out of the box; production must set real values.
    DEV_ADMIN_USERNAME=$(read_env_value "HTTP_BASIC_AUTH_USERNAME" 2>/dev/null || true)
    DEV_ADMIN_PASSWORD=$(read_env_value "HTTP_BASIC_AUTH_PASSWORD" 2>/dev/null || true)
    export HTTP_BASIC_AUTH_USERNAME="${HTTP_BASIC_AUTH_USERNAME:-${DEV_ADMIN_USERNAME:-admin}}"
    export HTTP_BASIC_AUTH_PASSWORD="${HTTP_BASIC_AUTH_PASSWORD:-${DEV_ADMIN_PASSWORD:-admin}}"
fi

if [[ ! -f "config/apps.json" ]]; then
    echo -e "${RED}[ERROR]${NC} No config/apps.json file found (copy config/apps.example.json)."
    exit 1
fi

# config/ is mounted read-only into the container, which runs as uid 1000
# (node). apps.json holds every app's login, so in prod (run as root) hand it
# to that uid alone instead of making it world-readable.
if [[ "$ENV" == "prod" ]]; then
    chown -R 1000:1000 config
    chmod 700 config
    chmod 600 config/apps.json
fi

# 2. Launch Logic
echo -e "${BLUE}[hetzner-hub]${NC} Preparing Docker services..."
if [[ "$REBUILD" == true ]]; then
    echo -e "${YELLOW}[hetzner-hub]${NC} --full flag active. Rebuilding from scratch..."
    "${COMPOSE[@]}" build --no-cache
    "${COMPOSE[@]}" up -d
else
    "${COMPOSE[@]}" up -d --build
fi

# 3. Nginx + SSL (prod only)
if [[ "$ENV" == "prod" ]]; then
    echo -e "${BLUE}[hetzner-hub]${NC} Configuring nginx and SSL..."

    DOMAIN=$(read_env_value "DOMAIN")
    APP_PORT=$(read_env_value "PORT")
    APP_PORT=${APP_PORT:-3300}

    if [[ -z "$DOMAIN" || "$DOMAIN" == *CHANGE_ME* ]]; then
        echo -e "${RED}[ERROR]${NC} DOMAIN is not set in $ENV_FILE."
        exit 1
    fi

    NGINX_CONF="/etc/nginx/sites-available/hetzner-hub"
    NGINX_LINK="/etc/nginx/sites-enabled/hetzner-hub"

    # One location handles the UI and /api. HTTP Basic Auth lives in the app,
    # so nginx only terminates TLS and forwards the Authorization header.
    cat > "$NGINX_CONF" << NGINX
server {
    server_name ${DOMAIN};

    location / {
        proxy_pass http://127.0.0.1:${APP_PORT};
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_http_version 1.1;
    }

    listen 80;
}
NGINX

    if [[ ! -L "$NGINX_LINK" ]]; then
        ln -s "$NGINX_CONF" "$NGINX_LINK"
        echo -e "${GREEN}[nginx]${NC} Site enabled."
    else
        echo -e "${GREEN}[nginx]${NC} Symlink already exists, skipping."
    fi

    nginx -t
    systemctl reload nginx
    echo -e "${GREEN}[nginx]${NC} Config applied."

    if certbot certificates 2>/dev/null | grep -q "$DOMAIN"; then
        echo -e "${CYAN}[certbot]${NC} Certificate exists, re-applying to nginx config..."
        certbot --nginx -d "$DOMAIN" --non-interactive --quiet
    else
        echo -e "${CYAN}[certbot]${NC} Obtaining new certificate for ${DOMAIN}..."
        certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email
    fi

    systemctl reload nginx
    echo -e "${GREEN}[certbot]${NC} SSL ready."
fi

# 4. Summary
LOCAL_PORT=$(read_env_value "PORT" 2>/dev/null || true)
LOCAL_PORT=${LOCAL_PORT:-3300}
echo -e "\n${BLUE}──────────────────────────────────────────────────${NC}"
echo -e "${GREEN}[hetzner-hub]${NC} hetzner-hub is UP (${ENV})"
echo -e "${BLUE}──────────────────────────────────────────────────${NC}"
echo -e "  Strategy:     $( [[ "$REBUILD" == true ]] && echo "Full Rebuild" || echo "Fast Start" )"
echo -e "  URL:          $( [[ "$ENV" == "prod" ]] && echo "https://${DOMAIN}" || echo "http://localhost:${LOCAL_PORT}" )"
if [[ "$ENV" == "prod" ]]; then
    echo -e "  Login:        HTTP Basic Auth (HTTP_BASIC_AUTH_* in $ENV_FILE)"
else
    echo -e "  Login:        HTTP Basic Auth (default admin / admin)"
fi
echo -e "  Apps:         ./config/apps.json"
echo -e "  Logs:         ${COMPOSE[*]} logs -f"
echo -e "${BLUE}──────────────────────────────────────────────────${NC}"
