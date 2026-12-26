#!/usr/bin/env bash
# 共享的本地 CI 配置：Run Tests、Build Check 与汉化流水线都从这里读取同一组
# 数据库、迁移和构建命令，避免工作流之间继续漂移。

set -euo pipefail

export ELECTRON_SKIP_BINARY_DOWNLOAD="1"
export MAIL_REQUIRE_ELECTRON="0"
export RUN_AI_TESTS="false"
export AUTH_SECRET="secret"
export GOOGLE_CLIENT_ID="client_id"
export GOOGLE_CLIENT_SECRET="client_secret"
export MICROSOFT_CLIENT_ID="client_id"
export MICROSOFT_CLIENT_SECRET="client_secret"
export MICROSOFT_WEBHOOK_CLIENT_STATE="test"
export GOOGLE_PUBSUB_TOPIC_NAME="topic"
export EMAIL_ENCRYPT_SECRET="secret"
export EMAIL_ENCRYPT_SALT="salt"
export INTERNAL_API_KEY="secret"
export NEXT_PUBLIC_BASE_URL="http://localhost:3000"
export DEFAULT_LLMS="openai:gpt-5.4-mini"
export NODE_OPTIONS="${NODE_OPTIONS:---max_old_space_size=16384}"
export TURBO_TELEMETRY_DISABLED="1"

DB_CONTAINER="inbox-zero-test-db"
DB_IMAGE="postgres:15@sha256:868b5ee219026c0f34c99d696d4494ccb3705cf1a18bed1e0b9de64d9c011ccd"
export DATABASE_URL="postgresql://postgres:postgres@localhost:5432/inboxzero_test"
export DIRECT_URL="$DATABASE_URL"

start_db() {
  docker rm -f "$DB_CONTAINER" >/dev/null 2>&1 || true
  docker run -d --name "$DB_CONTAINER" \
    -e POSTGRES_DB=inboxzero_test \
    -e POSTGRES_USER=postgres \
    -e POSTGRES_PASSWORD=postgres \
    -p 5432:5432 "$DB_IMAGE" >/dev/null
  for _ in $(seq 1 60); do
    if docker exec "$DB_CONTAINER" pg_isready -U postgres -d inboxzero_test >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  docker logs "$DB_CONTAINER" >&2 || true
  echo "Postgres 未在 60 秒内就绪" >&2
  return 1
}

migrate_db() {
  pnpm -F inbox-zero-ai exec prisma migrate deploy --config prisma.test-db.config.ts
}

case "${1:-}" in
  install)
    pnpm install --frozen-lockfile
    ;;
  static)
    node --test \
      .claude/skills/pr-watch/pr-digest.test.mjs \
      .claude/skills/pr-watch/pr-screenshots.test.mjs \
      .github/scripts/i18n-docs.test.mjs
    pnpm check
    node apps/web/scripts/check-suppressions.js
    pnpm typecheck:packages
    pnpm konsistent
    pnpm -F inbox-zero-ai check-enums
    pnpm -F inbox-zero-ai check-server-actions
    pnpm -F inbox-zero-ai check-client-redirects
    pnpm -F inbox-zero-ai check-test-fixtures
    ;;
  models)
    pnpm verify:models
    ;;
  packages-test)
    pnpm -r --filter '!inbox-zero-ai' --filter '!@inboxzero/desktop' --if-present test
    ;;
  web-tests)
    pnpm -F inbox-zero-ai test --run "--shard=${2:-1}/2"
    ;;
  db-tests)
    start_db
    migrate_db
    pnpm -F inbox-zero-ai test-db \
      __tests__/db/shared-conversations.test.ts \
      __tests__/db/snoozed-thread-scheduler.test.ts
    ;;
  integration-tests)
    export RUN_INTEGRATION_TESTS="true"
    pnpm -F inbox-zero-ai test-integration
    ;;
  build)
    pnpm turbo run build:ci --filter=./apps/web
    ;;
  cleanup-db)
    docker rm -f "$DB_CONTAINER" >/dev/null 2>&1 || true
    ;;
  full)
    trap 'docker rm -f "$DB_CONTAINER" >/dev/null 2>&1 || true' EXIT
    bash "$0" static
    bash "$0" models
    bash "$0" packages-test
    bash "$0" web-tests 1
    bash "$0" web-tests 2
    bash "$0" db-tests
    bash "$0" integration-tests
    bash "$0" build
    bash "$0" cleanup-db
    trap - EXIT
    ;;
  *)
    echo "用法：ci-validation.sh install|static|models|packages-test|web-tests <shard>|db-tests|integration-tests|build|cleanup-db|full" >&2
    exit 2
    ;;
esac
