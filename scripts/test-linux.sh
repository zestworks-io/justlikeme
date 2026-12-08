#!/usr/bin/env bash
# Typecheck and test the committed tree on Linux in Docker (the Node version CI uses), from macOS or Windows.
# Uncommitted changes are included: the tree is copied, not mounted, so the container never writes to your checkout.
set -euo pipefail
cd "$(dirname "$0")/.."
node_version=$(cat .node-version)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git ls-files -co --exclude-standard -z | tar --null -T - -cf - | tar -xf - -C "$work"
docker run --rm -v "$work":/src -w /src "node:${node_version}-bookworm" bash -c '
  set -e
  git config --global user.email ci@example.com && git config --global user.name CI
  corepack enable >/dev/null && corepack prepare pnpm@8 --activate >/dev/null
  pnpm install --frozen-lockfile --reporter=silent
  pnpm typecheck
  pnpm -r test
'
