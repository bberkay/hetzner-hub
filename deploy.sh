#!/usr/bin/env bash
set -euo pipefail

# ─────────────────────────────────────────────
# hetzner-hub - Remote Deployer
# Usage: ./deploy.sh --host <ssh_host> [--full]
#   --full wipes the remote app dir and rebuilds the image from scratch.
#   The hub keeps no state on the server: config/apps.json is shipped from here.
# ─────────────────────────────────────────────

BLUE='\033[1;34m'
GREEN='\033[1;32m'
YELLOW='\033[1;33m'
RED='\033[1;31m'
NC='\033[0m'

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOCAL_SOURCE="$SCRIPT_DIR/"
TARGET_DIR="/opt/hetzner-hub"

REMOTE_HOST=""
FULL_INSTALL=""

while [[ $# -gt 0 ]]; do
    case "$1" in
        --host)
            REMOTE_HOST="${2:-}"
            if [[ -z "$REMOTE_HOST" ]]; then
                echo -e "${RED}[ERROR]${NC} --host requires a value."
                exit 1
            fi
            shift 2
            ;;
        --full)
            FULL_INSTALL="--full"
            shift
            ;;
        -h|--help)
            echo "Usage: $0 --host <ssh_host> [--full]"
            exit 0
            ;;
        *)
            echo -e "${RED}[ERROR]${NC} Unknown argument: '$1'"
            exit 1
            ;;
    esac
done

# ── Validate ──────────────────────────────────────────────────────────────────
if [[ -z "$REMOTE_HOST" ]]; then
    echo -e "${RED}[ERROR]${NC} --host is required."
    echo "Usage: $0 --host <ssh_host> [--full]"
    exit 1
fi

if [[ ! -f "$LOCAL_SOURCE/.env.prod" ]]; then
    echo -e "${RED}[ERROR]${NC} No .env.prod file found (copy .env.prod.example)."
    exit 1
fi

if [[ ! -f "$LOCAL_SOURCE/config/apps.json" ]]; then
    echo -e "${RED}[ERROR]${NC} No config/apps.json file found (copy config/apps.example.json)."
    exit 1
fi

DOMAIN=$(grep -E '^DOMAIN=' "$LOCAL_SOURCE/.env.prod" | cut -d= -f2 | tr -d '"' || true)
if [[ -z "$DOMAIN" || "$DOMAIN" == *CHANGE_ME* ]]; then
    echo -e "${RED}[ERROR]${NC} DOMAIN is not set in .env.prod."
    exit 1
fi

echo -e "${BLUE}[deploy-hetzner-hub]${NC} Target:  ${GREEN}${REMOTE_HOST}:${TARGET_DIR}${NC}"
echo -e "${BLUE}[deploy-hetzner-hub]${NC} Domain:  ${GREEN}${DOMAIN}${NC}"

# ── 1. Full Teardown & Wipe (Remote) ──────────────────────────────────────────
if [[ -n "$FULL_INSTALL" ]]; then
    echo -e "${YELLOW}[deploy-hetzner-hub]${NC} Performing full remote wipe..."
    ssh "$REMOTE_HOST" bash -s -- "$TARGET_DIR" << 'REMOTE_EOF'
        TARGET="${1:-}"
        # Never wipe anything but a dedicated subdirectory of /opt.
        case "$TARGET" in
            *..*|"") echo "Refusing to wipe unsafe path: '$TARGET'"; exit 1 ;;
            /opt/?*) ;;
            *) echo "Refusing to wipe unsafe path: '$TARGET'"; exit 1 ;;
        esac
        if [[ -d "$TARGET" ]]; then
            cd "$TARGET"
            if [[ -f "./teardown.sh" ]]; then
                chmod +x teardown.sh
                sudo ./teardown.sh --env prod --full --force
            fi
            cd /
            sudo rm -rf "$TARGET"
        fi
        sudo mkdir -p "$TARGET"
        sudo chown "$USER":"$USER" "$TARGET"
REMOTE_EOF
fi

# ── 2. Sync Files ─────────────────────────────────────────────────────────────
# config/apps.json is shipped from here, so this machine is the source of
# truth for the app list. The local .env is never shipped.
ssh "$REMOTE_HOST" "sudo mkdir -p $TARGET_DIR && sudo chown \$USER:\$USER $TARGET_DIR"
echo -e "${BLUE}[deploy-hetzner-hub]${NC} Syncing files to ${REMOTE_HOST}:${TARGET_DIR}..."
rsync -az --delete \
    --exclude '.git/' \
    --exclude 'node_modules/' \
    --exclude '.env' \
    --exclude '.env.local' \
    --exclude '*.log' \
    "$LOCAL_SOURCE" "$REMOTE_HOST":"$TARGET_DIR/"
echo -e "${GREEN}[deploy-hetzner-hub]${NC} Sync complete."

# ── 3. Remote Setup (docker + nginx + ssl) ────────────────────────────────────
# setup.sh writes to /etc/nginx and runs certbot, so it needs root.
echo -e "${BLUE}[deploy-hetzner-hub]${NC} Running setup on $REMOTE_HOST..."
ssh "$REMOTE_HOST" bash -s -- "$TARGET_DIR" "$FULL_INSTALL" << 'REMOTE_EOF'
    set -euo pipefail
    cd "$1"
    chmod +x setup.sh teardown.sh
    sudo ./setup.sh --env prod ${2:-}
REMOTE_EOF

# ── 4. Health Check ───────────────────────────────────────────────────────────
echo -e "${BLUE}[deploy-hetzner-hub]${NC} Verifying container status..."
ssh "$REMOTE_HOST" "cd $TARGET_DIR && sudo docker compose --env-file .env.prod ps"

# ── 5. Summary ────────────────────────────────────────────────────────────────
echo -e "\n${BLUE}──────────────────────────────────────────────────${NC}"
echo -e "${GREEN}[deploy-hetzner-hub]${NC} hetzner-hub deployed successfully"
echo -e "${BLUE}──────────────────────────────────────────────────${NC}"
echo -e "  Host:       $REMOTE_HOST"
echo -e "  Remote dir: $TARGET_DIR"
echo -e "  Strategy:   $( [[ -n "$FULL_INSTALL" ]] && echo "Full Wipe & Reinstall" || echo "Fast Start" )"
echo -e "  URL:        https://${DOMAIN}"
echo -e "${BLUE}──────────────────────────────────────────────────${NC}"
