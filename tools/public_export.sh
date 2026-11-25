#!/bin/sh
# Builds a clean public copy of this repository in a new directory, then checks it.
#
#   tools/public_export.sh <target-dir>     export HEAD into <target-dir> (must not exist, or be empty)
#   tools/public_export.sh --check <dir>    only run the check on a directory
#
# What the copy is:
#   - the tracked files of HEAD (git archive), so nothing ignored or untracked can come along
#     (.env, *.sqlite, data/, vendor/, node_modules/, local backups);
#   - without the stills of the live run that show the Telegram names and chat ids of our test
#     accounts (devlog/live 03-06, 08-12, 17-23); devlog/live/REMOVED.md says what they showed;
#   - with a fresh history of one commit by Elite Product LLC. Those stills are in the working
#     history, so that history is not published and not rewritten; every working commit (hash,
#     date, subject) is written to devlog/HISTORY.md instead.
# Nothing is deleted anywhere, no remote is added, nothing is pushed.
# Exit code: 0 = exported and the check is clean; 1 = the check found something; 2 = not run.
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
AUTHOR_NAME='Elite Product LLC'
PRIVATE_STILLS='03 04 05 06 08 09 10 11 12 17 18 19 20 21 22 23'

# ---- the check -------------------------------------------------------------------------------
# The words looked for are put together from pieces, so this file does not match itself.
check() {
  dir=$1
  bad=0
  id_a="2130""481836"
  id_b="6180""094146"
  name_a="roman""1"
  name_b="Rom""an"
  agent="Ha""na"

  # scan <what> <grep options...>: every file outside .git, binaries read as text.
  scan() {
    what=$1
    shift
    hits=$(grep -r -a -l --exclude-dir=.git "$@" "$dir" 2>/dev/null || true)
    if [ -n "$hits" ]; then
      bad=1
      printf 'FAIL  %s\n' "$what"
      printf '%s\n' "$hits" | sed "s|^$dir/|        |"
    else
      printf 'ok    %s\n' "$what"
    fi
  }

  scan "no chat id of test account A"            -e "$id_a"
  scan "no chat id of test account B"            -e "$id_b"
  scan "no Telegram name of test account A"      -i -e "$name_a"
  scan "no first name of the test accounts"      -w -e "$name_b"
  scan "no agent name"                           -w -e "$agent"
  scan "no Telegram bot token"                   -E -e '[0-9]{8,10}:[A-Za-z0-9_-]{35}'
  scan "no API key or access token by its shape" -E -e 'sk-[A-Za-z0-9_-]{20,}' -e 'gh[pousr]_[A-Za-z0-9]{36,}' -e 'github_pat_[A-Za-z0-9_]{20,}' -e 'AKIA[0-9A-Z]{16}' -e 'xox[baprs]-[A-Za-z0-9-]{10,}' -e 'AIza[0-9A-Za-z_-]{35}'
  scan "no private key"                          -E -e '-----BEGIN [A-Z ]*PRIVATE KEY-----'
  scan "no secret set to a real value"           -E -e '(TELEGRAM_BOT_TOKEN|WEBHOOK_SECRET|APP_KEY|TTA_KEY)=[A-Za-z0-9_:/+-]{8,}'

  files=$(find "$dir" -path "$dir/.git" -prune -o \( -name '*.sqlite' -o -name '*.sqlite-*' -o -name '*.db' -o -name '.env' -o -name '.env.*' -o -name '*.bak' -o -name '*.pem' -o -name '*.key' -o -name '.DS_Store' \) -print)
  if [ -n "$files" ]; then
    bad=1
    printf 'FAIL  no database, .env, key or backup file\n'
    printf '%s\n' "$files" | sed "s|^$dir/|        |"
  else
    printf 'ok    no database, .env, key or backup file\n'
  fi

  dirs=''
  for d in node_modules vendor data dist; do
    if [ -e "$dir/$d" ]; then dirs="$dirs $d"; fi
  done
  if [ -n "$dirs" ]; then
    bad=1
    printf 'FAIL  no node_modules, vendor, data or dist:%s\n' "$dirs"
  else
    printf 'ok    no node_modules, vendor, data or dist\n'
  fi

  left=''
  for n in $PRIVATE_STILLS; do
    if [ -e "$dir/devlog/live/$n.png" ]; then left="$left $n"; fi
  done
  if [ -n "$left" ]; then
    bad=1
    printf 'FAIL  stills with real names are still there:%s\n' "$left"
  else
    printf 'ok    the 16 stills with real names or ids are not there\n'
  fi

  if [ -d "$dir/.git" ]; then
    n=$(git -C "$dir" rev-list --all --count)
    who=$(git -C "$dir" log --all --format='%an|%cn' | sort -u)
    if [ "$n" = 1 ] && [ "$who" = "$AUTHOR_NAME|$AUTHOR_NAME" ]; then
      printf 'ok    history: one commit, author and committer %s\n' "$AUTHOR_NAME"
    else
      bad=1
      printf 'FAIL  history: %s commit(s), author|committer: %s\n' "$n" "$who"
    fi
    if git -C "$dir" log --all --format='%an %ae %cn %ce %B' | grep -a -q -i -e "$id_a" -e "$id_b" -e "$name_a" -e "$agent"; then
      bad=1
      printf 'FAIL  a commit message or identity carries a name or id\n'
    else
      printf 'ok    commit message and identity carry no name or id\n'
    fi
    remotes=$(git -C "$dir" remote)
    if [ -n "$remotes" ]; then
      bad=1
      printf 'FAIL  a remote is set: %s\n' "$remotes"
    else
      printf 'ok    no remote\n'
    fi
  fi

  if [ "$bad" = 0 ]; then
    printf 'CHECK CLEAN: %s\n' "$dir"
  else
    printf 'CHECK FAILED: %s\n' "$dir"
  fi
  printf 'Not checked by this script: what is drawn inside the remaining images (look at them), and anything a text search cannot see.\n'
  return "$bad"
}

# ---- arguments -------------------------------------------------------------------------------
if [ "${1:-}" = '--check' ]; then
  [ -n "${2:-}" ] && [ -d "$2" ] || { echo "usage: $0 --check <dir>" >&2; exit 2; }
  if check "$(cd "$2" && pwd)"; then exit 0; else exit 1; fi
fi
[ $# = 1 ] || { echo "usage: $0 <target-dir> | --check <dir>" >&2; exit 2; }
TARGET=$1

if [ -e "$TARGET" ] && [ -n "$(ls -A "$TARGET" 2>/dev/null)" ]; then
  echo "refusing: $TARGET exists and is not empty (this script never deletes or overwrites anything)" >&2
  exit 2
fi
mkdir -p "$TARGET"
TARGET=$(cd "$TARGET" && pwd)
case "$TARGET/" in
  "$ROOT"/*) echo "refusing: the target is inside the working repository" >&2; exit 2 ;;
esac

if [ -z "${EXPORT_TREE:-}" ] && ! git -C "$ROOT" diff --quiet HEAD --; then
  echo "note: there are uncommitted changes to tracked files; they are NOT in the export (HEAD only)" >&2
fi
SHA=$(git -C "$ROOT" rev-parse --short HEAD)
# EXPORT_TREE: another tree to take the files from (the tests pass the working tree's tracked state).
TREE=${EXPORT_TREE:-HEAD}
EMAIL=$(git -C "$ROOT" log -1 --format=%ae)

# ---- the tracked files of HEAD, minus the private stills --------------------------------------
set --
for n in $PRIVATE_STILLS; do
  set -- "$@" --exclude "devlog/live/$n.png"
done
git -C "$ROOT" archive --format=tar "$TREE" | tar -x -f - -C "$TARGET" "$@"

# ---- the working history as a list ------------------------------------------------------------
COUNT=$(git -C "$ROOT" rev-list --count HEAD)
{
  printf '# Working history\n\n'
  printf 'This public copy starts with one commit. It was exported from our working repository at commit `%s` by `tools/public_export.sh`. ' "$SHA"
  printf 'The working history is not published, because its early commits hold screenshots with the Telegram names and chat ids of our own test accounts (see `live/REMOVED.md`). It is not rewritten either. '
  printf 'These are its %s commits, oldest first: hash, author date, subject (`git log --reverse --format="%%h | %%ad | %%s" --date=iso`).\n\n' "$COUNT"
  printf '```\n'
  git -C "$ROOT" log --reverse --format='%h | %ad | %s' --date=iso HEAD
  printf '```\n'
} > "$TARGET/devlog/HISTORY.md"

# ---- a fresh history: one commit, no remote ---------------------------------------------------
git init -q "$TARGET"
git -C "$TARGET" symbolic-ref HEAD refs/heads/main
git -C "$TARGET" add -A
GIT_AUTHOR_NAME=$AUTHOR_NAME GIT_AUTHOR_EMAIL=$EMAIL GIT_COMMITTER_NAME=$AUTHOR_NAME GIT_COMMITTER_EMAIL=$EMAIL \
  git -C "$TARGET" -c commit.gpgsign=false commit -q \
    -m "Tell-them-all: public copy of working commit $SHA" \
    -m "Exported by tools/public_export.sh. The working history ($COUNT commits from 23 Nov 2026) is listed in devlog/HISTORY.md; 16 stills of the live run with the names and ids of our test accounts are left out (devlog/live/REMOVED.md)."

printf 'exported %s (%s working commits) to %s: %s files, one commit, no remote, nothing pushed\n' "$SHA" "$COUNT" "$TARGET" "$(git -C "$TARGET" ls-files | wc -l | tr -d ' ')"
if check "$TARGET"; then exit 0; else exit 1; fi
