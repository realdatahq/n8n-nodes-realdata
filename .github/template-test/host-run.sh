#!/usr/bin/env bash
# Runs a template test on a server instead of GitHub Actions (Tokyo, 18 Dec 2026). Same steps as template-test.yml:
# fresh n8n with n8n-nodes-realdata, owner through the setup API, usage before and after, the test script.
# Usage: host-run.sh <template.json> <script.mjs>   (key in $TT/rd_key, mode 600, deleted by the caller)
set -u
# Tokyo has one CPU; pause the rolling recrawl like ops/tokyo/jobs/lib.sh does, and always resume it.
if systemctl is-active --quiet crawl-rolling.service; then
  systemctl kill -s STOP crawl-rolling.service && echo "rolling recrawl paused for the n8n template test"
fi
trap 'systemctl kill -s CONT crawl-rolling.service 2>/dev/null; pkill -f "[n]8n-tt/node_modules/.bin/n8n"; echo "rolling recrawl resumed, n8n stopped"' EXIT
TT=${TT:-$HOME/n8n-tt}
export PATH=/opt/node/bin:$PATH
export N8N_USER_FOLDER=$TT/home N8N_PORT=5690 N8N_RUNNERS_BROKER_PORT=5691 N8N_DIAGNOSTICS_ENABLED=false N8N_VERSION_NOTIFICATIONS_ENABLED=false \
  N8N_PERSONALIZATION_ENABLED=false N8N_TEMPLATES_ENABLED=false N8N_SECURE_COOKIE=false N8N_RUNNERS_ENABLED=false \
  NODE_OPTIONS=--max-old-space-size=700 DB_SQLITE_POOL_SIZE=1 N8N_RUNNERS_GRANT_TOKEN_TTL=600 N8N_RUNNERS_TASK_TIMEOUT=600 REST_TIMEOUT_MS=240000
export OWNER_EMAIL=demo.owner@example.com OWNER_PASSWORD=DemoOwner2026pass N8N_URL=http://127.0.0.1:5690
pkill -f "[n]8n-tt/node_modules/.bin/n8n" ; sleep 3
OUT=$TT/out; rm -rf "$OUT"; mkdir -p "$OUT"
K=$(cat "$TT/rd_key")
(nohup nice -n 5 "$TT/node_modules/.bin/n8n" start > "$TT/n8n.log" 2>&1 &)
for i in $(seq 1 200); do grep -q "Editor is now accessible" "$TT/n8n.log" && break; sleep 3; done
grep -E "Editor is now accessible|Version" "$TT/n8n.log" | head -2
for i in $(seq 1 30); do
  ok=$(curl -s -X POST $N8N_URL/rest/owner/setup -H 'Content-Type: application/json' \
    -d "{\"email\":\"$OWNER_EMAIL\",\"firstName\":\"Demo\",\"lastName\":\"Owner\",\"password\":\"$OWNER_PASSWORD\"}" | grep -o "$OWNER_EMAIL" | head -1)
  [ "$ok" = "$OWNER_EMAIL" ] && break; sleep 3
done
echo "owner: ${ok:-missing}"
curl -s -H "x-api-key: $K" https://realdatahq.com/api/v1/usage | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(JSON.stringify({used:j.used,remaining:j.remaining}))})' | tee "$OUT/usage_before.json"
cd "$TT" && RD_KEY="$K" TEMPLATE="$1" OUT_DIR="$OUT" SKIP_SHOTS=1 node "$2" 2>&1 | tee "$OUT/test-log.txt"; code=${PIPESTATUS[0]}
curl -s -H "x-api-key: $K" https://realdatahq.com/api/v1/usage | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(JSON.stringify({used:j.used,remaining:j.remaining}))})' | tee "$OUT/usage_after.json"
node -e 'const fs=require("fs"),o=process.argv[1];const d=JSON.parse(fs.readFileSync(o+"/usage_after.json")).used-JSON.parse(fs.readFileSync(o+"/usage_before.json")).used;let w="0";try{w=fs.readFileSync(o+"/expected_lookups.txt","utf8")}catch{};console.log(`lookups used during run: ${d} (expected ${w})`)' "$OUT" | tee "$OUT/usage_delta.txt"
tail -n 20 "$TT/n8n.log" > "$OUT/n8n-tail.txt"
echo "TEST EXIT $code"
