#!/usr/bin/env bash
# Task board for agents: GitHub issues, one column label each (board:todo/doing/verify/blocked).
# Done = issue closed (by its merged PR). Removed = closed as "not planned" (reversible: gh issue reopen).
set -euo pipefail
export GH_REPO=${GH_REPO:-$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null || git -C "$(dirname "$0")" remote get-url origin | sed -E "s#.*github.com[:/]##; s#\.git$##")}
COLS=(todo doing verify blocked)
usage() {
  cat <<'EOF'
scripts/board.sh list [column]                 board, oldest first per column
scripts/board.sh next                          number of the first todo task (P1 before P2 before P3)
scripts/board.sh create <title> <body-file> [extra,labels]   new task in todo
scripts/board.sh move <issue> <column> [comment]   todo|doing|verify|blocked
scripts/board.sh done <issue> [comment]        close as completed
scripts/board.sh remove <issue> <reason>       close as not planned
EOF
}
col_ok() { [[ " ${COLS[*]} " == *" $1 "* ]] || { echo "unknown column: $1" >&2; exit 2; }; }
strip() { gh issue edit "$1" $(printf -- '--remove-label board:%s ' "${COLS[@]}") >/dev/null 2>&1 || true; }

cmd=${1:-}; shift || true
case "$cmd" in
  list)
    for c in ${1:-${COLS[@]}}; do
      echo "== $c"
      gh issue list --state open --label "board:$c" --limit 100 --json number,title,labels \
        --jq 'sort_by(.number)[] | "#\(.number)  \(.title)  [\([.labels[].name | select(startswith("board:") | not)] | join(","))]"'
    done ;;
  next)
    for p in P1 P2 P3 ""; do
      n=$(gh issue list --state open --label board:todo ${p:+--label $p} --limit 100 --json number --jq 'sort_by(.number) | .[0].number // empty')
      [[ -n $n ]] && { echo "$n"; exit 0; }
    done
    exit 1 ;;
  create)
    [[ $# -ge 2 ]] || { usage; exit 2; }
    gh issue create --title "$1" --body-file "$2" --label "board:todo${3:+,$3}" ;;
  move)
    [[ $# -ge 2 ]] || { usage; exit 2; }
    col_ok "$2"; strip "$1"
    gh issue edit "$1" --add-label "board:$2" >/dev/null
    [[ -n ${3:-} ]] && gh issue comment "$1" --body "**board → $2**: $3" >/dev/null
    echo "#$1 → $2" ;;
  done)
    strip "$1"; gh issue close "$1" --reason completed ${2:+--comment "$2"} ;;
  remove)
    [[ $# -ge 2 ]] || { usage; exit 2; }
    strip "$1"; gh issue close "$1" --reason "not planned" --comment "Removed from board: $2" ;;
  *) usage; exit 2 ;;
esac
