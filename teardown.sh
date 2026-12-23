#!/usr/bin/env bash
set -euo pipefail

# ─────────────────────────────────────────────
# hetzner-hub - Unified Teardown
# Usage: ./teardown.sh [--env dev|prod] [--full] [--force]
#   --full also removes images and (prod) the nginx config.
#   config/ (apps.json) is NEVER deleted by this script.
# ─────────────────────────────────────────────

BLUE='\033[1;34m'
GREEN='\033[1;32m'
YELLOW='\033[1;33m'
RED='\033[1;31m'
NC='\033[0m'

ENV="dev"
FULL_CLEAN=false
FORCE=false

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
            FULL_CLEAN=true
            shift
            ;;
        --force|-y)
            FORCE=true
            shift
            ;;
        -h|--help)
            echo "Usage: $0 [--env dev|prod] [--full] [--force]"
            exit 0
            ;;
        *)
            echo -e "${RED}[ERROR]${NC} Unknown argument: '$1'"
            exit 1
            ;;
    esac
done

echo -e "${BLUE}[hetzner-hub]${NC} Environment: ${GREEN}${ENV}${NC}"

ENV_FILE=".env"
[[ "$ENV" == "prod" ]] && ENV_FILE=".env.prod"

COMPOSE=(docker compose)
[[ -f "$ENV_FILE" ]] && COMPOSE+=(--env-file "$ENV_FILE")

# 1. Warning and Confirmation (skipped with --force)
if [[ "$FORCE" == false ]]; then
    echo -e "\n${RED}[WARNING]${NC} This will stop and remove the hetzner-hub container."
    if [[ "$FULL_CLEAN" == true ]]; then
        echo -e "${RED}[WARNING]${NC} --full is set: Docker images will be removed."
    fi
    echo ""
    read -rp "  Continue? [y/N]: " CONFIRM
    [[ "${CONFIRM,,}" == "y" ]] || { echo -e "${BLUE}[hetzner-hub]${NC} Aborted."; exit 0; }

    if [[ "$ENV" == "prod" ]]; then
        echo -e "${YELLOW}[hetzner-hub]${NC} Production environment targeted."
        read -rp "  Are you absolutely sure? [type 'YES']: " PROD_CONFIRM
        if [[ "$PROD_CONFIRM" != "YES" ]]; then
            echo -e "${BLUE}[hetzner-hub]${NC} Aborted to protect production environment."
            exit 0
        fi
    fi
fi

# 2. Stop Containers
echo -e "${BLUE}[hetzner-hub]${NC} Stopping services..."
if [[ "$FULL_CLEAN" == true ]]; then
    "${COMPOSE[@]}" down --rmi all --remove-orphans
else
    "${COMPOSE[@]}" down --remove-orphans
fi

# 3. Nginx Cleanup (prod + --full)
if [[ "$ENV" == "prod" && "$FULL_CLEAN" == true ]]; then
    NGINX_CONF="/etc/nginx/sites-available/hetzner-hub"
    NGINX_LINK="/etc/nginx/sites-enabled/hetzner-hub"

    echo -e "${BLUE}[hetzner-hub]${NC} Removing nginx config..."
    [[ -L "$NGINX_LINK" ]] && rm "$NGINX_LINK" && echo -e "${GREEN}[nginx]${NC} Symlink removed."
    [[ -f "$NGINX_CONF" ]] && rm "$NGINX_CONF" && echo -e "${GREEN}[nginx]${NC} Config removed."

    nginx -t && systemctl reload nginx
    echo -e "${GREEN}[nginx]${NC} Nginx reloaded."
fi

# 4. Summary
echo -e "\n${BLUE}──────────────────────────────────────────────────${NC}"
echo -e "${GREEN}[hetzner-hub]${NC} hetzner-hub is DOWN (${ENV})"
echo -e "${BLUE}──────────────────────────────────────────────────${NC}"
log_imgs=$([ "$FULL_CLEAN" == true ] && echo -e "${RED}Purged${NC}" || echo -e "${GREEN}Preserved${NC}")
log_nginx=$([ "$ENV" == "prod" ] && [ "$FULL_CLEAN" == true ] && echo -e "${RED}Removed${NC}" || echo -e "${GREEN}Preserved${NC}")
echo -e "  Images:       $log_imgs"
echo -e "  Nginx config: $log_nginx"
echo -e "  App list:     ${GREEN}Preserved${NC} (./config/apps.json)"
echo -e "${BLUE}──────────────────────────────────────────────────${NC}"
