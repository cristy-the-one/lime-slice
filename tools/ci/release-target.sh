#!/usr/bin/env bash
# Decide which GitHub release a release.yml run may upload to.
# Usage: tools/ci/release-target.sh TAG < releases.json
# releases.json is the body of GET /repos/.../releases: one JSON array, or several arrays
# concatenated, which is what `gh api --paginate` prints. Drafts are in that list; the tags
# endpoint leaves them out.
# Prints the draft release's id when TAG already has a draft, or the word "create" when no
# release has TAG. Exits 1 when that release is already published, so the draft job stops
# before any installer job (they need it) can add files to a release people download.
set -euo pipefail

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "usage: tools/ci/release-target.sh TAG" >&2
  exit 2
fi
tag="$1"

# Read tag_name and draft off the first release with this tag. A later duplicate is ignored,
# matching the old `head -n 1` on the same list. Only draft == true may be reused.
decision="$(jq -s --arg tag "$tag" '
  [ .[] | if type == "array" then .[] else empty end ]
  | map(select(.tag_name == $tag))
  | if length == 0 then
      {action: "create"}
    elif .[0].draft == true then
      {action: "reuse", id: (.[0].id | tostring)}
    else
      {action: "published", tag: (.[0].tag_name // $tag)}
    end
')"

action="$(jq -r '.action' <<<"$decision")"
case "$action" in
  create)
    printf '%s\n' create
    ;;
  reuse)
    jq -r '.id' <<<"$decision"
    ;;
  published)
    found="$(jq -r '.tag' <<<"$decision")"
    printf '%s\n' "$found is already published; this run would add files to it. Bump the version, or delete/convert that release first." >&2
    exit 1
    ;;
  *)
    echo "release-target: could not read the releases list" >&2
    exit 1
    ;;
esac
