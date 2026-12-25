#!/bin/zsh
# 맥 미니 LaunchAgent가 부르는 래퍼 (scripts/launchd/README.md).
# 키·토큰은 ~/.invest-handoff.env (chmod 600)에 형진이 직접 둔다:
#   DART_API_KEY=...
#   CLOUDFLARE_API_TOKEN=...     # D1 편집 권한만 준 토큰
#   CLOUDFLARE_ACCOUNT_ID=...
#   SEC_USER_AGENT="이름 이메일"  # SEC 정책. 미국 분기 재무(sec-sync.mjs)에 쓴다
set -a; source "$HOME/.invest-handoff.env"; set +a
cd "$(dirname "$0")/../.." || exit 1          # worker/
# 하나가 실패해도 다른 하나는 돌리고, 실패가 있었으면 알림이 가게 0이 아닌 코드로 끝낸다
rc=0
/opt/homebrew/bin/node scripts/dart-sync.mjs "$@" || rc=1
/opt/homebrew/bin/node scripts/sec-sync.mjs "$@" || rc=1
/opt/homebrew/bin/node scripts/check-bars.mjs || rc=1   # 매시: 0으로 덮인 일봉 감시
exit $rc
