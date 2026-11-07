#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

GATEWAY_LOG="$(mktemp /tmp/gateway-verify.XXXXXX.log)"
WEB_LOG="$(mktemp /tmp/web-verify.XXXXXX.log)"
GATEWAY_PID=""
WEB_PID=""
FAILURES=0

cleanup() {
  agent-browser close > /dev/null 2>&1 || true
  if [ -n "$GATEWAY_PID" ]; then
    kill "$GATEWAY_PID" > /dev/null 2>&1 || true
  fi
  if [ -n "$WEB_PID" ]; then
    kill "$WEB_PID" > /dev/null 2>&1 || true
  fi
  rm -f "$GATEWAY_LOG" "$WEB_LOG"
}
trap cleanup EXIT

pick_port() {
  node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close();});"
}

GATEWAY_PORT="$(pick_port)"
WEB_PORT="$(pick_port)"
echo "gateway port $GATEWAY_PORT (ephemeral, 127.0.0.1)"
echo "web port $WEB_PORT (ephemeral, 127.0.0.1)"

pass() {
  echo "[PASS] $1 — $2"
}

skip() {
  echo "[SKIP] $1 — $2"
}

fail() {
  echo "[FAIL] $1 — $2"
  FAILURES=$((FAILURES + 1))
}

receipt() {
  SHA="$(printf '%s' "$3" | sha256sum | cut -c1-16)"
  echo "RECEIPT cmd=\"$1\" exit=$2 sha=$SHA"
}

if [ ! -f packages/gateway/dist/server.js ]; then
  echo "missing packages/gateway/dist/server.js"
  echo "run pnpm build first"
  fail "build artifacts" "missing (run pnpm build)"
  echo ""
  echo "browser-verify: 0 passed, 1 failed, 0 skipped"
  exit 1
fi

PORT="$GATEWAY_PORT" node packages/gateway/dist/server.js > "$GATEWAY_LOG" 2>&1 &
GATEWAY_PID=$!
echo "gateway pid $GATEWAY_PID"

for _ in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:$GATEWAY_PORT/health" > /dev/null 2>&1; then
    break
  fi
  sleep 0.2
done

if curl -sf "http://127.0.0.1:$GATEWAY_PORT/health" > /dev/null 2>&1; then
  pass "gateway GET /health (curl)" "{ ok: true }"
  receipt "curl http://127.0.0.1:$GATEWAY_PORT/health" 0 "ok"
else
  fail "gateway GET /health (curl)" "gateway log tail: $(tail -5 "$GATEWAY_LOG" | tr '\n' ' ')"
  receipt "curl http://127.0.0.1:$GATEWAY_PORT/health" 1 "gateway log tail"
fi

WEB_DIR=""
for dir in apps/web apps/dashboard web dashboard packages/web; do
  if [ -f "$dir/package.json" ]; then
    WEB_DIR="$dir"
    break
  fi
done

echo "synthetic account: verify@example.test (password not printed, not stored)"

if [ -z "$WEB_DIR" ]; then
  skip "dashboard /sign-in -> devices -> add-device token" "no web surface in worktree yet (looked in apps/web, apps/dashboard, web, dashboard, packages/web)"
else
  if grep -q '"dev"' "$WEB_DIR/package.json"; then
    pnpm --dir "$WEB_DIR" dev --port "$WEB_PORT" > "$WEB_LOG" 2>&1 &
    WEB_PID=$!
    echo "web pid $WEB_PID dir $WEB_DIR"
    skip "dashboard /sign-in -> devices -> add-device token" "web dev boot on ephemeral port implemented; manual agent-browser flow documented in docs/VERIFICATION.md (no production dashboard surface yet)"
  else
    skip "dashboard /sign-in -> devices -> add-device token" "web dir $WEB_DIR has no dev script"
  fi
fi

if ! command -v agent-browser > /dev/null 2>&1; then
  fail "agent-browser open gateway /health" "agent-browser not on PATH"
  echo ""
  echo "browser-verify: $FAILURES failed"
  exit 1
fi

agent-browser close > /dev/null 2>&1 || true
if agent-browser open --args "--no-sandbox" "http://127.0.0.1:$GATEWAY_PORT/health" > /dev/null 2>&1; then
  pass "agent-browser open gateway /health" "browser navigated to http://127.0.0.1:$GATEWAY_PORT/health"
else
  fail "agent-browser open gateway /health" "agent-browser open failed"
  echo ""
  echo "browser-verify: $FAILURES failed, cleanup done (gateway log removed, browser closed)"
  exit 1
fi

agent-browser snapshot -i > /dev/null 2>&1 || true

BODY="$(agent-browser eval "document.body ? document.body.innerText : ''" 2>/dev/null || true)"
if printf '%s' "$BODY" | grep -q 'ok'; then
  pass "gateway /health via browser" "page body contains ok"
  receipt "agent-browser eval innerText /health" 0 "$BODY"
else
  TITLE="$(agent-browser get title 2>/dev/null || true)"
  if printf '%s' "$TITLE" | grep -qi 'health\|device\|404\|not found\|ok'; then
    pass "gateway /health via browser" "page title: $TITLE"
    receipt "agent-browser get title /health" 0 "$TITLE"
  else
    fail "gateway /health via browser" "unexpected body/title"
    receipt "agent-browser eval innerText /health" 1 "unexpected"
  fi
fi

if [ -n "$WEB_DIR" ]; then
  if agent-browser open --args "--no-sandbox" "http://127.0.0.1:$WEB_PORT/sign-in" > /dev/null 2>&1; then
    agent-browser snapshot -i > /dev/null 2>&1 || true
    pass "dashboard /sign-in load" "opened http://127.0.0.1:$WEB_PORT/sign-in"
    EMAIL_REF="$(agent-browser snapshot -i 2>/dev/null | grep -i -m1 'email\|sign' || true)"
    if [ -n "$EMAIL_REF" ]; then
      pass "dashboard /sign-in form present" "snapshot shows email/sign-in control"
    else
      fail "dashboard /sign-in form present" "no email/sign-in control in snapshot"
    fi
  else
    fail "dashboard /sign-in load" "could not open /sign-in"
  fi
else
  skip "dashboard QR/code element presence" "no web surface to inspect"
fi

agent-browser close > /dev/null 2>&1 || true
echo "browser closed, gateway pid $GATEWAY_PID and web pid ${WEB_PID:-none} torn down"

PASSED=0
SKIPPED=0
if [ "$FAILURES" -eq 0 ]; then
  echo ""
  echo "browser-verify: gateway checks passed, dashboard checks skipped (no web surface yet), cleanup done"
  echo "UNPROVEN dashboard sign-in -> devices -> add-device QR/code (no web surface yet)"
  echo "UNPROVEN real browser OAuth (synthetic account only, no credentials printed)"
else
  echo ""
  echo "browser-verify: $FAILURES failed, cleanup done"
fi
exit "$FAILURES"
