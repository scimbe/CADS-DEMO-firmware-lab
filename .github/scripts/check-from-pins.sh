#!/usr/bin/env bash
# Every FROM of an external image must be pinned: an explicit tag (not "latest")
# AND a digest, e.g.  FROM codercom/code-server:4.146.0@sha256:<64 hex>
#
#   .github/scripts/check-from-pins.sh [root]     (default: repository root)
#
# Why: on 2026-12-05 `FROM codercom/code-server:latest` pulled code-server 4.146.0
# on a rebuild; its origin check changed behaviour and the IDE died in production.
# A moving tag makes a rebuild a silent upgrade. Updating a base image must be a
# reviewed diff of this file (and e2e/ws-origin-smoke.sh must stay green).
#
# Allowed without a pin: `FROM scratch` and FROM <earlier stage name>.
# Not allowed: variables in FROM (cannot be verified here) - write the literal ref.
# Exit 0 = all pinned, 1 = at least one violation (listed), 2 = usage error.
set -euo pipefail

ROOT="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
[ -d "$ROOT" ] || { echo "no such directory: $ROOT" >&2; exit 2; }

files=()
while IFS= read -r f; do files+=("$f"); done < <(
  find "$ROOT" \( -name .git -o -name node_modules \) -prune -o -type f \
    \( -name 'Dockerfile' -o -name 'Dockerfile.*' -o -name '*.Dockerfile' -o -name 'Containerfile' \) -print | sort)
[ "${#files[@]}" -gt 0 ] || { echo "no Dockerfile found under $ROOT" >&2; exit 2; }

bad=0
for f in "${files[@]}"; do
  rel="${f#"$ROOT"/}"
  stages=" "
  n=0
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    # FROM [--platform=...] image [AS name]   (case-insensitive keyword)
    if ! [[ "$line" =~ ^[[:space:]]*[Ff][Rr][Oo][Mm][[:space:]]+(.*)$ ]]; then continue; fi
    rest="${BASH_REMATCH[1]}"
    read -ra w <<<"$rest"
    i=0
    while [[ "${w[$i]:-}" == --* ]]; do i=$((i + 1)); done
    img="${w[$i]:-}"
    stage=""
    if [[ "${w[$((i + 1))]:-}" =~ ^[Aa][Ss]$ ]]; then stage="${w[$((i + 2))]:-}"; fi
    err=""
    if [ -z "$img" ]; then
      err="FROM without an image"
    elif [[ "$img" == *'$'* ]]; then
      err="variable in FROM ($img): write the literal image@digest"
    elif [ "$img" = scratch ] || [[ "$stages" == *" $img "* ]]; then
      err=""
    else
      name="${img%%@*}"
      last="${name##*/}"
      if [[ "$last" != *:* ]]; then
        err="no tag ($img)"
      elif [ "${last##*:}" = latest ]; then
        err=":latest ($img)"
      elif ! [[ "$img" =~ @sha256:[0-9a-f]{64}$ ]]; then
        err="tag without digest ($img)"
      fi
    fi
    if [ -n "$err" ]; then
      echo "UNPINNED $rel:$n: $err"
      bad=$((bad + 1))
    fi
    [ -n "$stage" ] && stages="$stages$stage "
  done <"$f"
done

if [ "$bad" -gt 0 ]; then
  echo "FAIL: $bad unpinned FROM line(s). Pin tag + digest: docker buildx imagetools inspect <image>:<tag>" >&2
  exit 1
fi
echo "ok: all FROM lines pinned in ${#files[@]} Dockerfile(s)"
