#!/usr/bin/env bash
# Project setup: install the GitHub CLI, authenticate, and write the
# deploy and provider token secrets listed in SECRETS.md.
#
# Usage:
#   bash scripts/setup.sh                 # interactive prompt for each secret
#   bash scripts/setup.sh --install-only  # only ensure gh is installed/auth'd
#   bash scripts/setup.sh --repo OWNER/NAME
#   bash scripts/setup.sh --force         # offer to overwrite existing secrets
#   bash scripts/setup.sh --from-env      # non-interactive, read VALUES from env
#   bash scripts/setup.sh --deploy-cloudflare  # after secrets, trigger the deploy workflow
#
# Existing secrets are skipped unless --force is passed. Values entered at the
# prompt are never echoed. Nothing is written to disk. When APP_SECRET is set
# in this run, the derived admin `/admin` login token is printed at the end.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO=""
APP_SECRET_VALUE=""
INSTALL_ONLY=0
FORCE=0
FROM_ENV=0
DEPLOY_CLOUDFLARE=0

usage() {
  sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO="${2:-}"; shift 2 ;;
    --install-only) INSTALL_ONLY=1; shift ;;
    --force) FORCE=1; shift ;;
    --from-env) FROM_ENV=1; shift ;;
    --deploy-cloudflare) DEPLOY_CLOUDFLARE=1; shift ;;
    -h|--help) usage 0 ;;
    *) echo "Unknown argument: $1" >&2; usage 1 ;;
  esac
done

say() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

need_sudo() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    die "root privileges required to run: $*"
  fi
}

ensure_gh() {
  if command -v gh >/dev/null 2>&1; then
    say "GitHub CLI already installed: $(gh --version | head -1)"
    return
  fi
  say "GitHub CLI (gh) not found; installing..."
  if command -v brew >/dev/null 2>&1; then
    brew install gh
  elif command -v apt-get >/dev/null 2>&1; then
    need_sudo apt-get update
    need_sudo apt-get install -y gh
  elif command -v dnf >/dev/null 2>&1; then
    need_sudo dnf install -y gh
  elif command -v yum >/dev/null 2>&1; then
    need_sudo yum install -y gh
  elif command -v apk >/dev/null 2>&1; then
    need_sudo apk add --no-cache github-cli
  elif command -v pacman >/dev/null 2>&1; then
    need_sudo pacman -S --noconfirm github-cli
  else
    die "no supported package manager found; install gh from https://cli.github.com"
  fi
  command -v gh >/dev/null 2>&1 || die "gh installation failed"
}

ensure_auth() {
  if gh auth status >/dev/null 2>&1; then
    say "GitHub CLI already authenticated."
    return
  fi
  say "Not authenticated; starting gh auth login..."
  gh auth login
}

detect_repo() {
  if [ -n "$REPO" ]; then
    return
  fi
  REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null || true)"
  if [ -z "$REPO" ]; then
    REPO="$(git remote get-url origin 2>/dev/null | sed -E 's#(git@github.com:|https://github.com/)##; s#\.git$##' || true)"
  fi
  [ -n "$REPO" ] || die "could not detect repo; pass --repo OWNER/NAME"
  say "Target repository: $REPO"
}

# Secret metadata, index-aligned. KIND is one of: value | file | generate-blank
SECRET_NAMES=(
  APP_SECRET
  TMDB_API_KEY
  BEAMUP_SSH_PRIVATE_KEY
  BEAMUP_REMOTE
  RAILWAY_TOKEN
  RAILWAY_SERVICE
  CLOUDFLARE_API_TOKEN
  MANIFEST_PROXY_SECRET
  FEBBOX_UI_COOKIE
  GRAMCINEMA_TOKEN
  KARTOONS_TOKEN
  GITHUB_TOKEN
  CLOUDFLARE_WORKER_URL
  CLOUDFLARE_TOKEN
  SEGMENT_PROXY_BASE_URL
)
SECRET_KINDS=(
  generate-blank
  value
  file
  value
  value
  value
  value
  generate-blank
  value
  value
  value
  value
  value
  value
  value
)
SECRET_DESCS=(
  "Root secret used by CI to derive admin/internal/manifest tokens (32+ random chars)"
  "TMDB v3 API key for metadata (optional)"
  "Beamup/Dokku deploy private key (path to a key file)"
  "Beamup/Dokku git remote, e.g. dokku@host:app"
  "Railway account/CLI token"
  "Railway service name (optional; defaults to unified-streams)"
  "Cloudflare API token for the manual deploy-cloudflare workflow (optional)"
  "Segment-proxy manifest signing secret (optional; can be generated)"
  "Febbox UI cookie from febbox.com (optional)"
  "GramCinema session token from bollywood.eu.org (optional)"
  "Kartoons device token (optional)"
  "GitHub PAT for updater rate-limit headroom (optional)"
  "Cloudflare Worker URL for log ingest/D1 backup (optional)"
  "Cloudflare ingest/dashboard token; must match Worker AUTH_TOKEN (optional)"
  "Segment-proxy Worker origin (optional)"
)

existing_secrets() {
  gh secret list --repo "$REPO" --json name -q '.[].name' 2>/dev/null || true
}

generate_secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))'
  fi
}

set_secret() {
  local name="$1" value="$2"
  printf '%s' "$value" | gh secret set "$name" --repo "$REPO" >/dev/null
  say "  set $name"
  if [ "$name" = "APP_SECRET" ]; then
    APP_SECRET_VALUE="$value"
  fi
}

print_admin_token() {
  local admin_token="" existing=""
  say ""
  if [ -n "$APP_SECRET_VALUE" ]; then
    if admin_token="$(APP_SECRET="$APP_SECRET_VALUE" node "$SCRIPT_DIR/derive-secret.mjs" admin 2>/dev/null)"; then
      say "Derived /admin login token (sign in with this, not APP_SECRET):"
      say "  $admin_token"
    else
      warn "could not derive admin token; run: APP_SECRET=... npm run secret:derive -- admin"
    fi
  else
    if [ "$FROM_ENV" -eq 0 ] && [ -t 0 ]; then
      IFS= read -r -s -p "APP_SECRET was not changed. Enter the existing value to print the /admin token (blank to skip): " existing || existing=""
      printf '\n'
      if [ -n "$existing" ]; then
        if admin_token="$(APP_SECRET="$existing" node "$SCRIPT_DIR/derive-secret.mjs" admin 2>/dev/null)"; then
          say "Derived /admin login token:"
          say "  $admin_token"
          return
        fi
        warn "could not derive admin token from the entered value"
      fi
    fi
    say "Print the /admin token with: APP_SECRET=<value> npm run secret:derive -- admin"
  fi
}

run_secrets() {
  [ -t 0 ] || [ "$FROM_ENV" -eq 1 ] || \
    die "no interactive terminal; re-run in a shell or use --from-env"

  local existing name kind desc value answer path
  existing="$(existing_secrets)"

  say ""
  say "Configuring GitHub Actions secrets for $REPO"
  say "Press Enter to skip a value. Inputs are hidden."
  say ""

  local i=0
  while [ "$i" -lt "${#SECRET_NAMES[@]}" ]; do
    name="${SECRET_NAMES[$i]}"
    kind="${SECRET_KINDS[$i]}"
    desc="${SECRET_DESCS[$i]}"
    i=$((i + 1))

    if printf '%s\n' "$existing" | grep -qx "$name" && [ "$FORCE" -eq 0 ]; then
      say "- $name: already set (use --force to change)"
      continue
    fi

    if [ "$FROM_ENV" -eq 1 ]; then
      value="${!name:-}"
      if [ -z "$value" ]; then
        say "- $name: skipped (env var not set)"
        continue
      fi
      say "- $name: from \$$name"
    else
      say "? $name — $desc"
      if [ "$kind" = "file" ]; then
        IFS= read -r -p "  path to file (blank to skip): " path || path=""
        if [ -z "$path" ]; then
          say "  skipped"
          continue
        fi
        [ -f "$path" ] || { warn "file not found: $path"; continue; }
        value="$(cat "$path")"
      else
        IFS= read -r -s -p "  value (blank to skip): " value || value=""
        printf '\n'
        if [ -z "$value" ] && [ "$kind" = "generate-blank" ]; then
          IFS= read -r -p "  blank entered; generate a random value? [Y/n]: " answer || answer=""
          case "$answer" in
            n|N|no|NO) value="" ;;
            *) value="$(generate_secret)"; say "  generated a random value" ;;
          esac
        fi
      fi
    fi

    if [ -z "$value" ]; then
      say "  skipped"
      continue
    fi

    set_secret "$name" "$value"
  done

  say ""
  say "Done. Current secrets:"
  gh secret list --repo "$REPO" 2>/dev/null || true
  print_admin_token
}

secret_is_set() {
  existing_secrets | grep -qx "$1"
}

# Make sure one secret exists, prompting only when missing.
ensure_secret() {
  local name="$1" desc="$2" kind="${3:-value}"
  if secret_is_set "$name"; then
    say "- $name: already set"
    return 0
  fi

  local value="" answer="" path=""
  if [ "$FROM_ENV" -eq 1 ]; then
    value="${!name:-}"
  elif [ -t 0 ]; then
    say "? $name — $desc"
    if [ "$kind" = "file" ]; then
      IFS= read -r -p "  path to file (blank to skip): " path || path=""
      [ -n "$path" ] && [ -f "$path" ] && value="$(cat "$path")"
    else
      IFS= read -r -s -p "  value (blank to skip): " value || value=""
      printf '\n'
      if [ -z "$value" ] && [ "$kind" = "generate-blank" ]; then
        IFS= read -r -p "  blank entered; generate a random value? [Y/n]: " answer || answer=""
        case "$answer" in
          n|N|no|NO) value="" ;;
          *) value="$(generate_secret)"; say "  generated a random value" ;;
        esac
      fi
    fi
  fi

  if [ -z "$value" ]; then
    warn "$name is not set"
    return 1
  fi
  set_secret "$name" "$value"
}

deploy_cloudflare() {
  say ""
  say "Preparing Cloudflare deploy..."
  local ok=0
  ensure_secret CLOUDFLARE_API_TOKEN \
    "Cloudflare API token (Workers Scripts:Edit, plus D1 Edit for migrations)" value || ok=1
  ensure_secret CLOUDFLARE_TOKEN \
    "Gateway token; also becomes the ingest Worker AUTH_TOKEN (must match)" generate-blank || ok=1
  ensure_secret MANIFEST_PROXY_SECRET \
    "Segment-proxy signing secret (must match the gateway)" generate-blank || ok=1
  [ "$ok" -eq 0 ] || die "required Cloudflare secrets are missing; aborting deploy"

  local ref
  ref="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
  [ "$ref" = "HEAD" ] && ref=""

  say ""
  say "Triggering deploy-cloudflare workflow..."
  if [ -n "$ref" ]; then
    gh workflow run deploy-cloudflare.yml --repo "$REPO" --ref "$ref"
  else
    gh workflow run deploy-cloudflare.yml --repo "$REPO"
  fi

  sleep 3
  local run_id
  run_id="$(gh run list --repo "$REPO" --workflow deploy-cloudflare.yml \
    --limit 1 --json databaseId -q '.[0].databaseId' 2>/dev/null || true)"
  if [ -n "$run_id" ]; then
    say "Watching run $run_id..."
    gh run watch "$run_id" --repo "$REPO" --exit-status || \
      die "deploy run failed; inspect with: gh run view $run_id --repo $REPO"
  else
    say "Run queued; check with: gh run list --repo $REPO --workflow deploy-cloudflare.yml"
  fi

  say ""
  say "Deploy requested. Point the gateway at the Workers (Cloudflare dashboard -> Workers & Pages):"
  say "  CLOUDFLARE_WORKER_URL=<https origin of unified-streams-ingest>"
  say "  CLOUDFLARE_TOKEN=<the CLOUDFLARE_TOKEN value you set>"
  say "  SEGMENT_PROXY_BASE_URL=<https origin of unified-streams-segments>"
  say "  MANIFEST_PROXY_SECRET=<the MANIFEST_PROXY_SECRET value you set>"
  say "  LOG_SINK=cloudflare"
}

main() {
  ensure_gh
  if [ "$INSTALL_ONLY" -eq 1 ]; then
    say "Install-only requested; skipping authentication and secret setup."
    exit 0
  fi
  ensure_auth
  detect_repo
  run_secrets
  if [ "$DEPLOY_CLOUDFLARE" -eq 1 ]; then
    deploy_cloudflare
  fi
}

main "$@"
