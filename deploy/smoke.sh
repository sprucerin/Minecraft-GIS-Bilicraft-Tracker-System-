#!/usr/bin/env bash
# Run from the repository root on a Linux host with Docker Engine.
# A random project, fresh mounts, and no real map addresses or .env file.
set -euo pipefail
umask 077
[[ $EUID == 0 ]] || { echo '请运行 sudo bash deploy/smoke.sh' >&2; exit 1; }
scratch=$(mktemp -d /tmp/mgis-test-XXXXXXXXXX)
project="mgis-test-$(openssl rand -hex 8)"
export MGIS_DATA_DIR="$scratch/data" MGIS_ADMIN_PASSWORD_FILE="$scratch/password"
export MGIS_PUBLIC_ORIGIN='' MGIS_TRUSTED_PROXY=''
install -d -o 10001 -g 10001 -m 700 "$MGIS_DATA_DIR"
openssl rand -hex 32 > "$MGIS_ADMIN_PASSWORD_FILE"
chown 10001:10001 "$MGIS_ADMIN_PASSWORD_FILE"
touch "$scratch/empty.env"
read -r MGIS_VISITOR_PORT MGIS_ADMIN_PORT < <(python3 - <<'PY'
import socket
with socket.socket() as a, socket.socket() as b:
    for s in (a, b):
        s.bind(('127.0.0.1', 0))
    print(a.getsockname()[1], b.getsockname()[1])
PY
)
export MGIS_VISITOR_PORT MGIS_ADMIN_PORT
dc() { docker compose --env-file "$scratch/empty.env" -f compose.yaml -p "$project" "$@"; }
cleanup() {
  dc down --rmi local && [[ $scratch == /tmp/mgis-test-?????????? ]] && rm -rf -- "$scratch"
}
trap cleanup EXIT
dc config -q
dc build mgis
dc run --rm --no-deps mgis init
dc up -d --wait --wait-timeout 180
expected=$(python3 -c 'import json, sys; print(json.load(sys.stdin)["version"])' < package.json)
version=$(dc exec -T mgis node dist/deploy.cjs --version)
[[ $version == "$expected" ]] || { echo "容器版本与源码不符" >&2; exit 1; }
echo "MGIS v$version"
curl -fsS "http://127.0.0.1:$MGIS_VISITOR_PORT/healthz"
if dc run --rm --no-deps mgis check; then echo "独占锁失效" >&2; exit 1; fi
dc exec -T mgis node --input-type=module <<'JS'
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
assert.equal(process.getuid(), 10001);
const password=readFileSync(process.env.GIS_WEB_ADMIN_PASSWORD_FILE,"utf8").trim();
const headers={Authorization:"Basic "+Buffer.from("admin:"+password).toString("base64"),"Content-Type":"application/json"};
const site="http://127.0.0.1:3001/api/";
const player={name:"Smoke",account:"Smoke",onlineMs:0,idleMs:0,firstSeen:1000,lastSeen:1000,
  currentWorld:"Paralon",lastX:8000,lastY:65,lastZ:-5000,pointsCount:1,sessionCount:1,health:20,armor:0,totalDistanceTraveled:0};
const data={schemaVersion:2,settings:{autoTrack:false,pollIntervalSec:37},stats:{Smoke:player},
  trajectories:{Smoke:[{world:"Paralon",x:8000,y:65,z:-5000,timestamp:1000,endTime:1000,sessionStart:1000}]},
  sessions:[{playerName:"Smoke",world:"Paralon",startTime:1000,endTime:1000,distance:0}]};
for(const [path,body] of [["database/import",data],["backups/trigger",{}]]) {
  const r=await fetch(site+path,{method:"POST",headers,body:JSON.stringify(body)});
  assert.equal(r.status,200,await r.text());
}
JS
dc stop mgis
dc logs mgis | grep 'MGIS 已关闭数据库'
dc run --rm --no-deps mgis check
mkdir "$scratch/archives"
bash deploy/data.sh backup "$MGIS_DATA_DIR" "$scratch/archives"
bash deploy/data.sh restore "$scratch"/archives/mgis-*/data.tar.gz "$scratch"
restored=("$scratch"/restored-*)
test -s "${restored[0]}/tracker.sqlite"
MGIS_DATA_DIR="${restored[0]}" dc run --rm --no-deps mgis check
dc up -d --force-recreate --wait --wait-timeout 180
dc exec -T mgis node --input-type=module <<'JS'
import {readFileSync,readdirSync} from "node:fs";
import assert from "node:assert/strict";
const password=readFileSync(process.env.GIS_WEB_ADMIN_PASSWORD_FILE,"utf8").trim();
const headers={Authorization:"Basic "+Buffer.from("admin:"+password).toString("base64")};
const res=await fetch("http://127.0.0.1:3001/api/status",{headers});
const {status,settings}=await res.json();
assert.equal(settings.pollIntervalSec,37);
assert.equal(status.totalDataPoints,1);
assert.ok(readdirSync(process.env.BILICRAFT_DATA+"/backups").includes(status.lastAutoBackupFilename));
assert.equal((await fetch("http://127.0.0.1:3000/api/players/Smoke")).status,200);
console.log("MGIS Docker 重建验收通过");
JS
