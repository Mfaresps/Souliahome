#!/bin/sh
# Runs the backend Jest suite before a deploy. Called from the repository root by BOTH pipelines:
# Jenkinsfile (stage «Tests») and Jenkins.deploy.groovy (the live souliahome-deploy job).
# Exit 0 = every test passed; anything else stops the pipeline before Deploy, so the live containers keep
# running the previous version.
#
# Safety: the test databases are two throw-away mongo containers with NO published ports and no volume
# shared with anything — the specs reach them only through the test container's own network namespace.
# The live database (soulia-mongodb) is never touched. Everything is removed at the end, pass or fail.
set -eu

TAG="${BUILD_NUMBER:-local}-$$"
NAME="soulia-ci-$TAG"
IMAGE="soulia-backend-test:$TAG"
MONGO_IMAGE="${CI_MONGO_IMAGE:-mongo:7}"

cleanup() {
  docker rm -fv "$NAME-db27018" "$NAME-db27017" >/dev/null 2>&1 || true
  docker rmi "$IMAGE" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

echo "=== test image (committed files of $(git rev-parse --short HEAD)) ==="
# git archive = exactly what is committed: no node_modules, backups or local files from this machine.
git archive --format=tar HEAD backend frontend/public scripts ci Jenkinsfile Jenkins.deploy.groovy \
  | docker build -f ci/backend-test.Dockerfile -t "$IMAGE" -

echo "=== test databases ==="
# 27017 and 27018 share one network namespace, because the specs use both «localhost» ports
# (27017 = most integration specs, 27018 with replica set souliaDev = the specs written for the local copy).
docker run -d --name "$NAME-db27017" "$MONGO_IMAGE" mongod --replSet souliaTest --port 27017 --bind_ip_all >/dev/null
docker run -d --name "$NAME-db27018" --network "container:$NAME-db27017" "$MONGO_IMAGE" \
  mongod --replSet souliaDev --port 27018 --bind_ip_all >/dev/null

start_replica_set() { # container port setName
  i=0
  until docker exec "$1" mongosh --quiet --port "$2" --eval 'db.adminCommand({ping:1}).ok' >/dev/null 2>&1; do
    i=$((i + 1))
    if [ "$i" -ge 60 ]; then echo "mongod on $2 did not start"; docker logs --tail 40 "$1" || true; exit 1; fi
    sleep 1
  done
  docker exec "$1" mongosh --quiet --port "$2" \
    --eval "rs.initiate({_id:'$3',members:[{_id:0,host:'127.0.0.1:$2'}]})" >/dev/null
  i=0
  until [ "$(docker exec "$1" mongosh --quiet --port "$2" --eval 'db.hello().isWritablePrimary' 2>/dev/null)" = "true" ]; do
    i=$((i + 1))
    if [ "$i" -ge 60 ]; then echo "replica set $3 did not elect a primary"; exit 1; fi
    sleep 1
  done
  echo "mongod $2 ready ($3)"
}
start_replica_set "$NAME-db27017" 27017 souliaTest
start_replica_set "$NAME-db27018" 27018 souliaDev

echo "=== jest ==="
echo "host: $(nproc 2>/dev/null || echo '?') CPUs · memory (MB):"; free -m 2>/dev/null || true
# SHOPIFY_SYNC_TEST_MONGO turns on the Shopify outbound-sync suite (skipped without a database).
# --init: Node does not reap orphaned processes when it is PID 1, and every browser spec leaves Chromium
# helper processes behind. Without an init process they pile up as zombies until Chromium can no longer start
# a page (every later browser spec then times out in its hooks, and Jest finally dies).
docker run --rm --init --network "container:$NAME-db27017" --shm-size=1g \
  -e SHOPIFY_SYNC_TEST_MONGO="mongodb://127.0.0.1:27018/soulia_ci_shopify_sync?replicaSet=souliaDev" \
  "$IMAGE"
