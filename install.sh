#!/usr/bin/env sh
set -eu

case "${1:-}" in
  -h|--help)
    cat <<'EOF'
Usage: install.sh [polyforge init options]

Build PolyForge Stacks and initialize the target Git repository.
With no options, install both stacks into the current project.
Pass --scope project --stacks STACKS --project PATH to select a different repository.
Pass --scope global --stacks STACKS --harnesses HARNESSES for a global install.
EOF
    exit 0
    ;;
esac

if ! command -v node >/dev/null 2>&1 || ! node -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  process.exit(major > 24 || (major === 24 && minor >= 11) ? 0 : 1);
'; then
  printf '%s\n' 'PolyForge Stacks requires Node.js 24.11 or newer.' >&2
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  printf '%s\n' 'PolyForge Stacks requires npm.' >&2
  exit 1
fi

root=$(cd "$(dirname "$0")" && pwd -P)
if [ "$#" -eq 0 ]; then
  set -- --scope project --stacks adlc,adlc-creative
fi
npm --prefix "$root" run build
exec node "$root/bin/polyforge.mjs" init "$@"
