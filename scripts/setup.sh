#!/usr/bin/env bash
# Project setup: install the GitHub CLI, authenticate, and write the
# deploy and provider token secrets listed in SECRETS.md.
#
# Usage:
#   bash scripts/setup.sh                 # set secrets, then offer to deploy
#   bash scripts/setup.sh --install-only  # only ensure gh is installed/auth'd
#   bash scripts/setup.sh --secrets-only  # set secrets; never deploy
#   bash scripts/setup.sh --deploy-cloudflare  # always deploy, no confirmation
#   bash scripts/setup.sh --repo OWNER/NAME
#   bash scripts/setup.sh --force         # offer to overwrite existing secrets
#   bash scripts/setup.sh --from-env      # non-interactive, read VALUES from env
#   bash scripts/setup.sh --keep-urls     # keep existing Worker URL secrets
#
# Existing secrets are skipped unless --force is passed. Values entered at the
# prompt are never echoed. Nothing is written to disk. When APP_SECRET is set
# in this run, the derived admin `/admin` login token is printed at the end.
# After setup, an interactive run offers to deploy Cloudflare and the app; the
# Worker URLs are read back from the deploy logs and refreshed, because a stale
# or malformed URL can stop the app at startup. Pass --keep-urls to keep them
# (for example, when fronting the Worker with a custom domain).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO=""
APP_SECRET_VALUE=""
INSTALL_ONLY=0
FORCE=0
FROM_ENV=0
DEPLOY_CLOUDFLARE=0
SECRETS_ONLY=0
KEEP_URLS=0

usage() {
  sed -n '2,/^set -euo/{/^set -euo/d;p;}' "$0" | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO="${2:-}"; shift 2 ;;
    --install-only) INSTALL_ONLY=1; shift ;;
    --force) FORCE=1; shift ;;
    --from-env) FROM_ENV=1; shift ;;
    --secrets-only) SECRETS_ONLY=1; shift ;;
    --deploy-cloudflare) DEPLOY_CLOUDFLARE=1; shift ;;
    --keep-urls) KEEP_URLS=1; shift ;;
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
# Only user-supplied values are prompted. APP_SECRET, CLOUDFLARE_TOKEN, and
# MANIFEST_PROXY_SECRET are generated silently, and the Worker URLs are read
# back from the deploy log after a Cloudflare deploy.
SECRET_NAMES=(
  TMDB_API_KEY
  BEAMUP_SSH_PRIVATE_KEY
  BEAMUP_REMOTE
  RAILWAY_TOKEN
  RAILWAY_SERVICE
  CLOUDFLARE_API_TOKEN
  FEBBOX_UI_COOKIE
  GRAMCINEMA_TOKEN
  KARTOONS_TOKEN
  UPDATER_GITHUB_TOKEN
)
SECRET_KINDS=(
  value
  file
  value
  value
  value
  value
  value
  value
  value
  value
)
SECRET_DESCS=(
  "TMDB v3 API key for metadata (optional)"
  "Beamup/Dokku deploy private key (path to a key file)"
  "Beamup/Dokku git remote, e.g. dokku@host:app"
  "Railway account/CLI token"
  "Railway service name (optional; defaults to unified-streams)"
  "Cloudflare API token for the manual deploy-cloudflare workflow (optional)"
  "Febbox UI cookie from febbox.com (optional)"
  "GramCinema session token from bollywood.eu.org (optional)"
  "Kartoons device token (optional)"
  "GitHub personal access token for updater rate limits (optional; exposed to the app as GITHUB_TOKEN)"
)

GENERATED_SECRETS=(APP_SECRET CLOUDFLARE_TOKEN MANIFEST_PROXY_SECRET)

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

# Generate the values that should not bother the user. An explicit env value
# wins; otherwise an existing secret is kept and a missing one is generated.
ensure_generated_secrets() {
  local name value
  for name in "${GENERATED_SECRETS[@]}"; do
    value="${!name:-}"
    if [ -z "$value" ] && secret_is_set "$name"; then
      say "- $name: already set"
      continue
    fi
    if [ -z "$value" ]; then
      value="$(generate_secret)"
      say "- $name: generated"
    fi
    set_secret "$name" "$value"
  done
}

print_admin_token() {
  local admin_token="" existing=""
  say ""
  if [ -n "$APP_SECRET_VALUE" ] && [ "$FROM_ENV" -eq 0 ] && [ -t 1 ]; then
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

extract_worker_url() {
  local run_id="$1" worker="$2"
  gh run view "$run_id" --repo "$REPO" --log 2>/dev/null \
    | grep -oE "https://${worker}\.[A-Za-z0-9._-]+\.workers\.dev" \
    | head -n 1
}

save_worker_url() {
  local name="$1" url="$2" label="$3"
  if [ -z "$url" ]; then
    warn "could not read the $label URL from the deploy log; set $name manually"
    return 0
  fi
  if secret_is_set "$name" && [ "$KEEP_URLS" -eq 1 ]; then
    say "- $name: already set (kept; detected $url)"
    return 0
  fi
  set_secret "$name" "$url"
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
  [ "$ok" -eq 0 ] || { warn "required Cloudflare secrets are missing; aborting deploy"; return 1; }

  local ref
  ref="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
  [ "$ref" = "HEAD" ] && ref=""

  say ""
  say "Triggering deploy-cloudflare workflow..."
  if [ -n "$ref" ]; then
    gh workflow run deploy-cloudflare.yml --repo "$REPO" --ref "$ref" || {
      warn "could not dispatch the workflow; is it pushed to '$ref'?"
      return 1
    }
  else
    gh workflow run deploy-cloudflare.yml --repo "$REPO" || {
      warn "could not dispatch the workflow; push it first"
      return 1
    }
  fi

  sleep 3
  local run_id=""
  run_id="$(gh run list --repo "$REPO" --workflow deploy-cloudflare.yml \
    --limit 1 --json databaseId -q '.[0].databaseId' 2>/dev/null || true)"
  if [ -z "$run_id" ]; then
    say "Run queued; check with: gh run list --repo $REPO --workflow deploy-cloudflare.yml"
    return 0
  fi

  say "Watching run $run_id..."
  if ! gh run watch "$run_id" --repo "$REPO" --exit-status; then
    warn "deploy run failed; inspect with: gh run view $run_id --repo $REPO"
    return 1
  fi

  say ""
  say "Reading Worker addresses from the deploy log..."
  save_worker_url CLOUDFLARE_WORKER_URL \
    "$(extract_worker_url "$run_id" unified-streams-ingest)" "ingest Worker"
  save_worker_url SEGMENT_PROXY_BASE_URL \
    "$(extract_worker_url "$run_id" unified-streams-segments)" "segment proxy"

  say ""
  say "Triggering the app deploy (ci.yml) so the new settings are applied..."
  if ! gh workflow run ci.yml --repo "$REPO" --ref main; then
    warn "could not trigger ci.yml on main; push a commit to run it"
  fi

  say ""
  say "Done. The Cloudflare Workers are deployed and the app deploy was triggered."
  say "Watch the app deploy with: gh run list --repo $REPO --workflow ci.yml"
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
  ensure_generated_secrets
  say ""
  say "Done. Current secrets:"
  gh secret list --repo "$REPO" 2>/dev/null || true
  print_admin_token

  local do_deploy=0 answer=""
  if [ "$DEPLOY_CLOUDFLARE" -eq 1 ]; then
    do_deploy=1
  elif [ "$SECRETS_ONLY" -eq 0 ] && [ "$FROM_ENV" -eq 0 ] && [ -t 0 ]; then
    IFS= read -r -p "Deploy Cloudflare Workers and redeploy the app now? [y/N]: " answer || answer=""
    case "$answer" in
      y|Y|yes|YES) do_deploy=1 ;;
    esac
  fi

  if [ "$do_deploy" -eq 1 ]; then
    deploy_cloudflare || warn "deploy did not complete; see the messages above"
  fi
}

main "$@"
