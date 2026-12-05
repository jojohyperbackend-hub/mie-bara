#!/usr/bin/env bash
# Test semua endpoint API client QuickOrder dengan satu skrip curl.
#
# Pakai:
#   chmod +x test-api.sh
#   ./test-api.sh                                  # default http://localhost:3000
#   BASE_URL=https://mie-bara.vercel.app ./test-api.sh
#
# ORIGIN harus cocok dengan ALLOWED_ORIGIN di server, kalau tidak checkout kena 403.
# Secara default ORIGIN = BASE_URL.

set -u

BASE_URL="${BASE_URL:-http://localhost:3000}"
ORIGIN="${ORIGIN:-$BASE_URL}"
USERNAME="${USERNAME:-tes curl $RANDOM}"
COOKIES="$(mktemp)"
trap 'rm -f "$COOKIES"' EXIT

pass=0
fail=0

# hit METHOD PATH "deskripsi" "status yang diharapkan (dipisah |)" [opsi curl tambahan...]
hit() {
  local method="$1" path="$2" desc="$3" expect="$4"; shift 4
  local body status
  body="$(curl -sS -X "$method" "$BASE_URL$path" \
    -b "$COOKIES" -c "$COOKIES" \
    -w $'\n%{http_code}' "$@")"
  status="${body##*$'\n'}"
  body="${body%$'\n'*}"
  LAST_BODY="$body"
  printf '\n\033[1m%s %s\033[0m  (%s)\n' "$method" "$path" "$desc"
  if [[ "|$expect|" == *"|$status|"* ]]; then
    printf '  \033[32mOK\033[0m   HTTP %s (harap %s)\n' "$status" "$expect"
    pass=$((pass+1))
  else
    printf '  \033[31mGAGAL\033[0m HTTP %s (harap %s)\n' "$status" "$expect"
    fail=$((fail+1))
  fi
  printf '  %s\n' "${body:0:400}"
}

echo "BASE_URL = $BASE_URL"
echo "ORIGIN   = $ORIGIN"
echo "USERNAME = $USERNAME"

# 1. Health check
hit GET "/api/health" "health check" "200"

# 2. Status paket + harga + stok + status toko (butuh username)
hit GET "/api/menu/paket?username=$(printf %s "$USERNAME" | sed 's/ /%20/g')" \
  "status paket, harga, stok, buka/tutup toko" "200|503"

# 3. Status pesanan saya sebelum checkout (belum ada cookie pesanan -> 404)
hit GET "/api/orders/saya" "status pesanan saya sebelum pesan" "404"

# 4a. Ambil tantangan anti-spam
hit GET "/api/orders/tantangan" "ambil tantangan anti-spam" "200"
CHALLENGE_JSON="$LAST_BODY"

# 4b. Pecahkan tantangan (butuh Node.js)
PROOF="$(node -e '
const { createHash } = require("node:crypto");
const t = JSON.parse(process.argv[1]);
const zeros = (b) => { let n = 0; for (const x of b) { if (x === 0) { n += 8; continue; } return n + Math.clz32(x) - 24; } return n; };
for (let c = 0; c < 50000000; c++) {
  if (zeros(createHash("sha256").update(t.tantangan + "." + c).digest()) >= t.kesulitan) {
    process.stdout.write(t.tantangan + "." + t.tanda_tangan + "." + c);
    process.exit(0);
  }
}
process.exit(1);
' "$CHALLENGE_JSON" 2>/dev/null)"
echo "  bukti: ${PROOF:0:40}..."

# 4c. Checkout: butuh Idempotency-Key + Origin + bukti anti-spam + body JSON
hit POST "/api/orders" "checkout 1 Mie Bara bayar tunai" "200|409|503" \
  -H "Origin: $ORIGIN" \
  -H "X-Checkout-Proof: $PROOF" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(cat /proc/sys/kernel/random/uuid 2>/dev/null || python3 -c 'import uuid;print(uuid.uuid4())')" \
  --data "{\"username\":\"$USERNAME\",\"menu_items\":[{\"name\":\"Mie Bara\",\"variant\":null,\"qty\":1}],\"payment_method\":\"tunai\"}"

# Ambil id pesanan dari hasil checkout (kalau 200)
ORDER_ID="$(printf %s "$LAST_BODY" | grep -oE '"id":"[0-9a-f-]{36}"' | head -1 | sed -E 's/.*"id":"([^"]+)".*/\1/')"

# 5. Status pesanan by id
if [[ -n "$ORDER_ID" ]]; then
  hit GET "/api/orders/$ORDER_ID/status" "status pesanan by id (dari checkout)" "200"
  # 6. Status pesanan saya setelah checkout (cookie pesanan sudah ada)
  hit GET "/api/orders/saya" "status pesanan saya setelah pesan" "200"
else
  echo $'\n(checkout tidak mengembalikan id - toko mungkin tutup/stok habis, lewati tes status by id)'
  hit GET "/api/orders/11111111-1111-4111-8111-111111111111/status" \
    "status pesanan id acak (harap 404)" "404"
fi

# 7. Validasi ditolak: id bukan UUID -> 400
hit GET "/api/orders/bukan-uuid/status" "status id tidak valid" "400"

# 8. Checkout tanpa Idempotency-Key -> 400
hit POST "/api/orders" "checkout tanpa Idempotency-Key" "400" \
  -H "Origin: $ORIGIN" \
  -H "Content-Type: application/json" \
  --data "{\"username\":\"$USERNAME\",\"menu_items\":[{\"name\":\"Mie Bara\",\"variant\":null,\"qty\":1}],\"payment_method\":\"tunai\"}"

# 9. Checkout origin asing -> 403
hit POST "/api/orders" "checkout origin asing (harap 403)" "403" \
  -H "Origin: https://penyusup.example" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(cat /proc/sys/kernel/random/uuid 2>/dev/null || python3 -c 'import uuid;print(uuid.uuid4())')" \
  --data "{\"username\":\"$USERNAME\",\"menu_items\":[{\"name\":\"Mie Bara\",\"variant\":null,\"qty\":1}],\"payment_method\":\"tunai\"}"

# 10. Checkout tanpa bukti anti-spam -> 400
hit POST "/api/orders" "checkout tanpa bukti anti-spam (harap 400)" "400" \
  -H "Origin: $ORIGIN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(cat /proc/sys/kernel/random/uuid 2>/dev/null || python3 -c 'import uuid;print(uuid.uuid4())')" \
  --data "{\"username\":\"$USERNAME\",\"menu_items\":[{\"name\":\"Mie Bara\",\"variant\":null,\"qty\":1}],\"payment_method\":\"tunai\"}"

# 11. Reset antrian internal: tanpa tanda tangan QStash -> 401
hit POST "/api/internal/reset-queue" "reset antrian tanpa tanda tangan QStash (harap 401)" "401" \
  -H "Content-Type: application/json" --data '{}'

printf '\n\033[1mHasil: %d OK, %d GAGAL\033[0m\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]]
