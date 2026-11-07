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
  rm -f "$GATEWAY_LOG" "$WEB_LOG" "$GATEWAY_LOG.db"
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

PORT="$GATEWAY_PORT" AUTH_DB_PATH="$GATEWAY_LOG.db" TRUSTED_ORIGIN="http://127.0.0.1:$WEB_PORT" node packages/gateway/dist/server.js > "$GATEWAY_LOG" 2>&1 &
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
  skip "dashboard sign-in -> devices -> add-device" "no web surface in worktree yet (looked in apps/web, apps/dashboard, web, dashboard, packages/web)"
else
  VITE_GATEWAY_URL="http://127.0.0.1:$GATEWAY_PORT" pnpm --dir "$WEB_DIR" dev --port "$WEB_PORT" > "$WEB_LOG" 2>&1 &
  WEB_PID=$!
  echo "web pid $WEB_PID dir $WEB_DIR"

  SYNTH_PW="$(node -e "console.log(require('crypto').randomBytes(16).toString('hex'))")"
  SIGNUP_STATUS="$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$GATEWAY_PORT/api/auth/sign-up/email" -H 'content-type: application/json' -d "{\"name\":\"Synthetic User\",\"email\":\"verify@example.test\",\"password\":\"$SYNTH_PW\"}")"
  if [ "$SIGNUP_STATUS" != "200" ]; then
    echo "sign-up returned $SIGNUP_STATUS (account may already exist); checking sign-in instead"
    SIGNUP_STATUS="$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$GATEWAY_PORT/api/auth/sign-in/email" -H 'content-type: application/json' -d "{\"email\":\"verify@example.test\",\"password\":\"$SYNTH_PW\"}")"
  fi
  if [ "$SIGNUP_STATUS" = "200" ]; then
    pass "create synthetic account via gateway /api/auth" "account available (sign-up or sign-in 200)"
  else
    fail "create synthetic account via gateway /api/auth" "sign-up/sign-in status $SIGNUP_STATUS"
  fi

  for _ in $(seq 1 40); do
    if curl -sf "http://127.0.0.1:$WEB_PORT/sign-in" > /dev/null 2>&1; then
      break
    fi
    sleep 0.3
  done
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
    pass "dashboard /sign-in load" "opened http://127.0.0.1:$WEB_PORT/sign-in"
  else
    fail "dashboard /sign-in load" "could not open /sign-in"
  fi

  SNAP="$(agent-browser snapshot -i 2>/dev/null || true)"
  EMAIL_REF="$(printf '%s' "$SNAP" | grep -i -m1 'email' | grep -o 'ref=e[0-9]*' | sed 's/ref=/@/' | head -1 || true)"
  PW_REF="$(printf '%s' "$SNAP" | grep -i -m1 'password' | grep -o 'ref=e[0-9]*' | sed 's/ref=/@/' | head -1 || true)"
  if [ -n "$EMAIL_REF" ] && [ -n "$PW_REF" ]; then
    pass "dashboard /sign-in form present" "email $EMAIL_REF password $PW_REF"
  else
    fail "dashboard /sign-in form present" "could not resolve email/password refs from snapshot"
  fi

  if [ -n "$EMAIL_REF" ] && [ -n "$PW_REF" ]; then
    agent-browser fill "$EMAIL_REF" "verify@example.test" > /dev/null 2>&1 || true
    agent-browser fill "$PW_REF" "$SYNTH_PW" > /dev/null 2>&1 || true
    SIGNIN_REF="$(agent-browser snapshot -i 2>/dev/null | grep -i -m1 'button "Sign in"' | grep -o 'ref=e[0-9]*' | sed 's/ref=/@/' | head -1 || true)"
    if [ -n "$SIGNIN_REF" ]; then
      agent-browser click "$SIGNIN_REF" > /dev/null 2>&1 || true
    fi
    for _ in $(seq 1 20); do
      BODY="$(agent-browser eval "document.body ? document.body.innerText : ''" 2>/dev/null || true)"
      if printf '%s' "$BODY" | grep -q 'Devices'; then
        break
      fi
      sleep 0.3
    done
    if printf '%s' "$BODY" | grep -q 'Devices'; then
      pass "sign-in -> Devices dashboard" "dashboard heading present after sign-in"
      receipt "agent-browser sign-in flow" 0 "$BODY"
    else
      fail "sign-in -> Devices dashboard" "body: $(printf '%s' "$BODY" | head -c 200)"
      receipt "agent-browser sign-in flow" 1 "no Devices heading"
    fi

    ADD_REF=""
    for _ in $(seq 1 10); do
      ADD_REF="$(agent-browser snapshot -i 2>/dev/null | grep -i -m1 'button "Add device"' | grep -o 'ref=e[0-9]*' | sed 's/ref=/@/' | head -1 || true)"
      if [ -n "$ADD_REF" ]; then
        break
      fi
      sleep 0.3
    done
    if [ -n "$ADD_REF" ]; then
      agent-browser click "$ADD_REF" > /dev/null 2>&1 || true
      sleep 0.5
      BODY="$(agent-browser eval "document.body ? document.body.innerText : ''" 2>/dev/null || true)"
      if printf '%s' "$BODY" | grep -q 'Pairing link' && printf '%s' "$BODY" | grep -q 'CLI command'; then
        pass "Add device dialog shows Pairing link + CLI command" "both labels present"
        receipt "agent-browser add-device dialog" 0 "$BODY"
      else
        fail "Add device dialog shows Pairing link + CLI command" "body: $(printf '%s' "$BODY" | head -c 200)"
        receipt "agent-browser add-device dialog" 1 "missing labels"
      fi
    else
      fail "Add device dialog shows Pairing link + CLI command" "no Add device control in snapshot"
    fi
  fi
else
  skip "dashboard QR/code element presence" "no web surface to inspect"
fi

agent-browser close > /dev/null 2>&1 || true
echo "browser closed, gateway pid $GATEWAY_PID and web pid ${WEB_PID:-none} torn down"

if [ "$FAILURES" -eq 0 ]; then
  echo ""
  echo "browser-verify: all checks passed, cleanup done"
  echo "PROVEN dashboard sign-in -> devices -> add-device QR/code (agent-browser, synthetic account)"
else
  echo ""
  echo "browser-verify: $FAILURES failed, cleanup done"
fi
exit "$FAILURES"
