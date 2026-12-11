# 칭찬스티커 (`Test_Sticker`) Supabase PostgreSQL 데이터베이스 아키텍처 및 운영 가이드

## 1. 아키텍처 개요 (Supabase Database Architecture)

본 문서는 `yyyuuqq-git/Test_Sticker` 칭찬스티커 애플리케이션의 프로덕션급 Supabase PostgreSQL 17 데이터베이스 기반과 로컬 기본 저장소(SQLite / 브라우저 격리 LocalStorage) 간의 경계 및 보안 설계를 정의합니다.

핵심 설계 원칙:
1. **2계층 스키마 물리 격리 (`public` vs `app_private`)**:
   - `public` 스키마: PostgREST Data API에 노출되는 애플리케이션 도메인 테이블(`praise_boards`, `praise_stickers`, `board_goal_histories`, `notification_subscriptions`) 및 `security_invoker = true` 뷰(`board_progress_summary`)만 배치합니다. 평문 비밀번호(`editor_pin`)나 원본 세션 토큰은 절대 저장하지 않습니다.
   - `app_private` 스키마: PostgREST `api.schemas`에서 완전히 제외된 비노출 내부 보안 스키마입니다. 솔트 처리된 bcrypt PIN 해시(`board_credentials`), SHA-256 해시만 기록되는 편집 세션·일회용 확인 토큰(`editor_edit_sessions`), 수정·삭제가 불가능한 불변 감사 로그(`audit_logs`)를 격리 보관합니다.
2. **칭찬스티커 전역 격리 규칙(Universal Isolation Rules)의 DB 엔진 내장**:
   - 애플리케이션 코드에만 의존하지 않고 PostgreSQL `CHECK` 제약 조건(`public.is_allowed_app_board_id(id, app_namespace)`)과 `RLS` 정책(`app_namespace = (SELECT public.current_request_namespace())`)으로 타 앱 보드(`BON_WOOK_*`, `CAT_*`, `GUN_*`, `CHAEDO_*`, `FISH_*`, `0427`, `1` 등)의 유입과 교차 조회를 원천 차단합니다.
3. **로컬 기본 저장소(SQLite / LocalStorage) 보존 및 점진적 통합**:
   - 웹 클라이언트는 `config.js`가 없을 때 100% 오프라인 로컬 모드(`test_` 접두사 격리 LocalStorage)로 안전하게 동작합니다.
   - Python 데이터 접근 계층(`praise_sticker_db`)은 로컬 `SQLitePraiseRepository`(`PRAISE_STICKER_BACKEND=sqlite`)를 기본값으로 유지하며, 명시적 환경 변수 설정 시에만 `SupabasePraiseRepository`로 전환됩니다.

---

## 2. 엔티티 및 관계 정의 (Entities & Referential Integrity)

```mermaid
erDiagram
    praise_boards ||--o{ praise_stickers : "ON DELETE CASCADE (board_id)"
    praise_boards ||--|| board_credentials : "ON DELETE CASCADE (board_id)"
    praise_boards ||--o{ editor_edit_sessions : "ON DELETE CASCADE (board_id)"
    praise_boards ||--o{ notification_subscriptions : "ON DELETE CASCADE (board_id)"
    praise_boards |o--o{ board_goal_histories : "ON DELETE SET NULL (board_uuid)"
    praise_boards ||..o{ audit_logs : "Logical board_id (NO CASCADE - Audit Preserved)"
```

### 외래키 및 삭제 전파(`ON DELETE`) 설계 근거
| 자식 테이블 | 참조 대상 | 삭제 정책 | 설계 근거 |
| :--- | :--- | :--- | :--- |
| `public.praise_stickers` | `public.praise_boards(id)` | `ON DELETE CASCADE` | 보드 삭제 확인 완료 시 해당 보드의 슬롯 스티커를 함께 정리 |
| `public.notification_subscriptions` | `public.praise_boards(id)` | `ON DELETE CASCADE` | 삭제된 보드에 대한 알림 구독 메타데이터 자동 정리 |
| `app_private.board_credentials` | `public.praise_boards(id)` | `ON DELETE CASCADE` | 보드 수명주기와 PIN 해시 수명주기 일치 |
| `app_private.editor_edit_sessions` | `public.praise_boards(id)` | `ON DELETE CASCADE` | 삭제된 보드의 편집 세션 즉시 무효화 |
| `public.board_goal_histories` | `public.praise_boards(board_uuid)` | `ON DELETE SET NULL` | 보드가 초기화·삭제되더라도 달성 완료한 보상 이력(`board_id`, `reward_snapshot`)은 영구 보존 |
| `app_private.audit_logs` | 논리 참조(`board_id TEXT`) | **CASCADE 금지** | 보드 삭제를 포함한 모든 보안·운영 감사 추적 이력이 절대 연쇄 소실되지 않도록 보장 |

---

## 3. 스키마 및 데이터 사전 (Schema & Data Dictionary)

### 3.1 `public.praise_boards`
| 컬럼명 | 타입 | 제약 조건 | 설명 |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY`, 대문자 정규화, `is_allowed_app_board_id(id, app_namespace)` | 보드 공유 코드 (테스트 환경: `^TEST_BOARD_[1-9][0-9]*$`) |
| `board_uuid` | `UUID` | `NOT NULL UNIQUE DEFAULT gen_random_uuid()` | 내부 및 이력 연결용 불변 대리 키 |
| `app_namespace` | `TEXT` | `NOT NULL DEFAULT 'test'`, `IN ('test','moon','cat','gun','chaedo','fish')` | 스티커판 앱 고유 격리 네임스페이스 |
| `owner_user_id` | `UUID` | `REFERENCES auth.users(id) ON DELETE SET NULL` | Supabase Auth 인증 소유자 ID (선택적 소유권 바인딩) |
| `title` | `TEXT` | `NOT NULL`, 공백 제외 `1..120`자 | 칭찬판 제목 |
| `app_title` | `TEXT` | `NULL` 또는 `1..120`자 | 상단 커스텀 앱 로고 타이틀 |
| `target_count` | `INTEGER` | `NOT NULL DEFAULT 30`, `BETWEEN 1 AND 100` | 목표 스티커 개수 |
| `reward_text` | `TEXT` | `NOT NULL DEFAULT ''`, `<= 300`자 | 목표 달성 보상 문구 |
| `theme_color` | `TEXT` | `NOT NULL DEFAULT '#EC4899'`, `^#[0-9A-F]{6}$` | 보드 대표 테마 색상 (`#RRGGBB`) |
| `reader_role_name` | `TEXT` | `NOT NULL`, `1..80`자 | 조회 전용 모드 표시 명칭 |
| `editor_role_name` | `TEXT` | `NOT NULL`, `1..80`자 | 편집 가능 모드 표시 명칭 |
| `custom_labels` | `JSONB` | `NOT NULL DEFAULT '{}'`, `jsonb_typeof = 'object'` | 확장 UI 라벨 메타데이터 |
| `is_archived` | `BOOLEAN` | `NOT NULL DEFAULT false` | 소프트 아카이브 여부 |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` | UTC 생성·수정 시각 (`trg_praise_boards_updated_at`) |

### 3.2 `public.praise_stickers`
| 컬럼명 | 타입 | 제약 조건 | 설명 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | 스티커 고유 UUID |
| `board_id` | `TEXT` | `NOT NULL REFERENCES public.praise_boards(id) ON DELETE CASCADE` | 소속 보드 코드 (`UNIQUE (board_id, sticker_index)`) |
| `sticker_index` | `INTEGER` | `NOT NULL`, `(0..99) OR 999` | 슬롯 인덱스 (`0..99`) 또는 레거시 호환 테마 슬롯(`999`) |
| `sticker_type` | `SMALLINT` | `NOT NULL DEFAULT 0`, `0..19` | 스티커 그래픽 타입 번호 |
| `memo` | `TEXT` | `NOT NULL DEFAULT ''`, `<= 500`자 | 칭찬 메모 텍스트 |
| `attached_by_user_id` | `UUID` | `REFERENCES auth.users(id) ON DELETE SET NULL` | 부착한 인증 사용자 ID |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | `NOT NULL` (UTC) | 최초 부착 및 메모 수정 시각 |

### 3.3 `public.board_goal_histories`
- 목표 달성 시점의 `board_id`, `board_uuid`, `app_namespace`, `achieved_count`, `target_count`, `reward_snapshot`, `achieved_at`, `fulfilled_at`, `metadata(JSONB)`를 기록합니다.
- `CHECK (achieved_count >= target_count)` 제약으로 미달성 보드의 오기록을 방지합니다.

### 3.4 `public.notification_subscriptions`
- PWA Web Push, 향후 Telegram 또는 Webhook 알림 연동을 위한 메타데이터 테이블입니다.
- 원본 푸시 인증 비밀키나 봇 토큰을 일반 컬럼에 저장하지 않고, `endpoint_fingerprint`와 `vault_secret_id UUID`(`vault.secrets` 참조용)만 보관합니다.

### 3.5 `app_private` 내부 보안 테이블 3종
1. **`app_private.board_credentials`**: `board_id`, `pin_hash` (`extensions.crypt(..., extensions.gen_salt('bf', 10))` bcrypt 해시 전용, `LIKE '$2%'`), `failed_attempts`, `locked_until`, `rotated_at`, `updated_at`.
2. **`app_private.editor_edit_sessions`**: `id(UUID)`, `board_id`, `token_hash` (64자리 hex SHA-256 해시 전용 — 원본 토큰 저장 불가), `scope` (`editor_session` | `delete_board_confirm` | `pin_rotate_confirm`), `action_fingerprint`, `issued_to_user_id`, `created_at`, `expires_at`, `consumed_at`, `revoked_at`.
3. **`app_private.audit_logs`**: `id(UUID)`, `occurred_at`, `actor_role`, `actor_user_id`, `operation`, `board_id`, `target_resource`, `previous_state(JSONB)`, `new_state(JSONB)`, `result`, `reason`, `correlation_id(UUID)`.

### 3.6 주요 인덱스 목록
- 모든 외래키 컬럼 인덱스 완비: `praise_boards_owner_user_id_idx`, `praise_stickers_board_id_idx`, `praise_stickers_attached_by_user_id_idx`, `board_goal_histories_board_uuid_idx`, `notification_subscriptions_board_id_idx`, `notification_subscriptions_owner_user_id_idx`, `editor_edit_sessions_issued_to_user_idx`.
- 실제 쿼리 패턴 최적화 부분·복합 인덱스:
  - `praise_boards_active_ns_created_idx (app_namespace, created_at ASC) WHERE is_archived = false`
  - `praise_stickers_active_slots_idx (board_id, sticker_index ASC) WHERE sticker_index < 100`
  - `editor_edit_sessions_board_active_idx (board_id, scope, expires_at) WHERE revoked_at IS NULL AND consumed_at IS NULL`
  - `audit_logs_board_occurred_idx (board_id, occurred_at DESC)` 및 `audit_logs_correlation_idx (correlation_id)`

---

## 4. 보안, RLS 및 확인 배리어 모델 (Security & RLS Model)

1. **`USING (true)` 전면 금지 및 `initPlan` 최적화**:
   - `public` 스키마의 모든 테이블에 `ENABLE ROW LEVEL SECURITY` 및 `FORCE ROW LEVEL SECURITY`가 활성화되어 있습니다.
   - 모든 정책에서 `user_metadata`(`raw_user_meta_data`) 참조를 금지하고, `(SELECT auth.uid())`, `(SELECT public.current_request_namespace())`, `(SELECT app_private.has_valid_editor_token(id))` 서브쿼리 래핑을 적용하여 행 단위 재평가를 방지합니다.
   - `x-app-namespace` 헤더(또는 `app.current_namespace`)가 없거나 타 앱 네임스페이스인 요청은 `SELECT` 시 **0건**이 반환됩니다.
2. **UPDATE 정책 이중 검증 (`USING` + `WITH CHECK`) 및 소유권 변조 차단**:
   - 모든 `UPDATE` 정책은 기존 행 권한(`USING`)과 변경 후 행 제약(`WITH CHECK`)을 동시에 검증하며, `trg_praise_boards_immutable_identity` 트리거가 `id`, `board_uuid`, `app_namespace`, `owner_user_id` 재할당 시도를 차단합니다.
3. **PIN 해시 보호 및 무차별 대입 잠금 (Brute-Force Lockout)**:
   - `public.verify_board_pin`은 5회 연속 실패 시 `locked_until = now() + interval '15 minutes'`를 커밋하고 `PIN_LOCKOUT` 감사 로그를 남깁니다. 잠금 기간 중에는 올바른 PIN을 입력해도 거부됩니다.
   - `public.rotate_board_pin`으로 PIN 변경 시 해당 보드의 기존 활성 편집 세션을 즉시 일괄 폐기(`revoked_at`)합니다.
4. **일회용 삭제 확인 배리어 (One-Time Delete Confirmation Barrier)**:
   - `anon` 및 `authenticated` 역할에는 `public.praise_boards`에 대한 직접 `DELETE` 권한이 부여되지 않습니다.
   - 보드를 삭제하려면 먼저 활성 편집 세션으로 `public.issue_board_delete_confirmation(board_id)`을 호출해 `delete_board:<namespace>:<board_id>` 지문(`action_fingerprint`)에 귀속된 단기 일회용 확인 토큰(`pconf_...`, 기본 5분 만료)을 발급받은 뒤, `public.delete_board_confirmed(board_id, confirm_token)`으로 1회 소비해야 합니다. 다른 보드에 재사용하거나 이미 소비된 토큰을 재전송하면 즉시 거부(`CONFIRM_REJECT`)됩니다.
5. **불변 감사 로그 (`app_private.audit_logs`)**:
   - 일반 런타임 역할은 테이블 접근 권한 자체가 없으며, 관리자·슈퍼유저를 포함한 어떠한 역할이라도 `UPDATE` 또는 `DELETE`를 시도하면 `trg_audit_logs_immutable` 트리거가 `42501` 예외를 발생시켜 감사 기록 훼손을 원천 차단합니다.

---

## 5. 데이터베이스 역할 및 최소 권한 모델 (Roles & Privileges)

- `ALTER DEFAULT PRIVILEGES IN SCHEMA public` 및 `supabase/config.jsonc`의 `"auto_expose_new_tables": false` 설정을 통해 신규 객체의 자동 노출을 차단(Opt-in `GRANT`)했습니다.
- 역할별 권한 매트릭스:
  - `anon`: `public` 내 `praise_boards`(`SELECT, UPDATE`), `praise_stickers`(`SELECT, INSERT, UPDATE, DELETE`), `board_goal_histories`(`SELECT, INSERT`), `board_progress_summary`(`SELECT`), 공개 게이트키퍼 RPC 5종 `EXECUTE` (모든 작업은 RLS 및 세션 토큰 검증 통과 필수, `praise_boards` 직접 `DELETE` 불가).
  - `authenticated`: `anon` 권한 + 본인 소유 `notification_subscriptions`(`SELECT, INSERT, UPDATE, DELETE`).
  - `praise_app_readonly` / `praise_app_runtime`: 백엔드 직접 DB 연결 시 사용할 최소 권한 `NOLOGIN` 역할 계층.
  - `service_role`: 백엔드 관리 작업용 역할이며 `app_private.audit_logs`에 대해서도 `SELECT`만 허용(`UPDATE`/`DELETE` 미부여 + 불변 트리거 적용). 절대 브라우저·프론트엔드·Git에 노출하지 않습니다.

---

## 6. 환경 분리 및 데이터 저장 경계 (Environment Separation & Data Ownership)

### 6.1 4단계 환경 분리
| 환경 | 설정값 (`PRAISE_STICKER_ENV`) | 허용 대상 DB | 보호 가드 |
| :--- | :--- | :--- | :--- |
| 로컬 개발 | `local` (기본값) | 로컬 SQLite / 브라우저 `test_` LocalStorage | 원격 네트워크 호출 없음, 운영 DB ref(`uewhzfktonpasqjnlzhm`) 차단 |
| 자동화 테스트 | `test` | 인메모리 PostgreSQL 17(PGlite) / 임시 SQLite / 전용 테스트 Supabase(`rpskrthnalgccaexawrh`) | 운영 DB ref 감지 시 `ProductionIsolationError` 즉시 발생, 합성 데이터(`TEST_BOARD_x`)만 허용 |
| 스테이징 | `staging` | 별도 스테이징 Supabase 프로젝트 | 파괴적 테스트 초기화 함수(`assert_destructive_test_operation_allowed`) 실행 차단 |
| 프로덕션 | `production` | 각 운영 스티커판 전용 환경 | `AppNamespace.TEST`(`Test_Sticker`)에서는 `production` 모드 진입 자체를 하드 차단 |

### 6.2 로컬(SQLite / LocalStorage) vs Supabase PostgreSQL 데이터 분담
- **로컬 저장소 유지 항목**:
  - 오프라인 기본 구동 데이터(Python 기본 `SQLitePraiseRepository`의 로컬 보드·스티커·감사 DB 및 브라우저 `test_` LocalStorage 캐시).
  - 기기별 개인 UI/알림 토글 선호도(`test_notif_setting_push`, `sound`, `vibrate`, `toast`) 및 보드 드래그 정렬 순서(`test_board_order`).
  - 브라우저 탭 단위의 단기 편집 세션 토큰(`sessionStorage` 내 `test_editor_token_<BOARD_ID>`).
- **Supabase PostgreSQL 저장 항목 (클라우드 연동 활성화 시)**:
  - 다중 기기 실시간 공유 보드(`public.praise_boards`), 슬롯 스티커(`public.praise_stickers`), 목표 달성 보상 이력(`public.board_goal_histories`), 알림 구독 메타데이터(`public.notification_subscriptions`).
  - 서버 측 솔트 해시 PIN 및 잠금 카운터(`app_private.board_credentials`), 해시된 세션·확인 토큰(`app_private.editor_edit_sessions`), 불변 감사 로그(`app_private.audit_logs`).
- 로컬 SQLite/LocalStorage에서 원격 Supabase로의 자동 양방향 동기화나 운영 데이터 자동 이관은 수행하지 않습니다.

---

## 7. 마이그레이션, 테스트, 배포 및 롤백 절차

### 7.1 마이그레이션 워크플로우 (`supabase/migrations/`)
신규 스키마 변경 시 대시보드 직접 수정을 금지하고 반드시 CLI로 타임스탬프 마이그레이션 파일을 생성합니다:
```powershell
"" | npx supabase migration new <descriptive_change_name> --workdir .
```
작성 후 UTF-8(BOM 없음) 인코딩을 유지하고 아래 자동화 검증을 실행합니다.

### 7.2 자동화 테스트 실행 절차
```powershell
# 1. PostgreSQL 17(PGlite WASM) 마이그레이션·제약·인덱스·RLS·잠금·불변 감사 검증 + 프론트엔드 격리 검증
npm test

# 2. Python SQLite/Supabase 리포지토리 단위·계약·재시도 검증 및 정적 분석
uv run pytest -v
uv run mypy
uv run ruff check src tests/python
uv run ruff format --check src tests/python
```
Docker 로컬 스택 또는 원격 테스트 DB 연결 환경에서는 pgTAP 스위트(`supabase/tests/database/01_schema_and_security.test.sql`)를 `npx supabase test db`로 추가 실행할 수 있습니다.

### 7.3 원격 테스트 Supabase(`Test_Sticker`, `rpskrthnalgccaexawrh`) 배포 절차
> **주의**: 배포 전 연결 대상 프로젝트가 운영 DB(`uewhzfktonpasqjnlzhm`)가 아닌 테스트 전용 프로젝트(`rpskrthnalgccaexawrh`)인지 반드시 확인하십시오.

```powershell
# 1. 전용 스코프 토큰 인증 및 테스트 프로젝트 링크
npx supabase login
npx supabase link --project-ref rpskrthnalgccaexawrh

# 2. 적용 예정 마이그레이션 사전 검증 (Dry-Run)
npx supabase db push --dry-run

# 3. 마이그레이션 적용 및 합성 시드 반영 (테스트 전용 프로젝트에서만 --include-seed 허용)
npx supabase db push
```
배포 직후 Supabase Security/Performance Advisors를 실행해 `lints: []` 상태를 확인합니다.

### 7.4 롤백 및 복구 절차 (Rollback & Forward-Recovery)
- **원칙**: 이미 원격에 배포된 마이그레이션 파일을 덮어쓰거나 삭제하지 않으며, `supabase db reset --linked`를 운영 또는 공유 데이터 환경에서 절대 실행하지 않습니다.
- **전진 복구(Forward-Fix Migration)**: 정책·인덱스·함수 결함 발견 시 `npx supabase migration new fix_<issue>`로 새 마이그레이션을 추가하여 `CREATE OR REPLACE FUNCTION`, `DROP POLICY IF EXISTS ... CREATE POLICY`, `DROP INDEX IF EXISTS`로 안전하게 교정합니다.
- **비상 차단**: 키 또는 세션 노출 의심 시 `UPDATE app_private.editor_edit_sessions SET revoked_at = timezone('utc', now()) WHERE revoked_at IS NULL;`을 실행하여 모든 활성 편집 토큰을 즉시 무효화합니다.

---

## 8. 현재 제한 사항 및 원격 배포 보류 사유 (Known Limitations & Blockers)

1. **원격 Supabase 스키마 미적용 (사용자 승인 보류 정책 준수)**:
   - 작업 지침(원격 Supabase 배포 보류 및 로컬 구현·검증 완료 후 보고)에 따라 원격 `Test_Sticker`(`rpskrthnalgccaexawrh`) 프로젝트에는 스키마 변경을 적용하지 않았으며, 현재 원격 `public` 테이블(`0개`)과 마이그레이션 이력(`0개`)은 초기 빈 상태로 보존되어 있습니다.
2. **로컬 Docker 컨테이너 미설치**:
   - 현재 호스트 Windows 환경에 Docker Desktop/Podman 데몬이 설치되어 있지 않아 `npx supabase start` 컨테이너 스택 대신 실제 PostgreSQL 17 엔진을 WebAssembly로 컴파일한 `@electric-sql/pglite`(`pgcrypto` 포함)를 통해 4개 마이그레이션과 `seed.sql`, RLS 역할 전환(`SET LOCAL ROLE anon/authenticated`)을 100% 실제 Postgres 엔진 위에서 검증했습니다.
3. **향후 전환 고려 사항**:
   - 추후 `Test_Sticker` 검증 완료 후 운영 스티커판(`달`, `고양이`, `건`, `채소가게`, `수산시장`)으로 보안 스키마를 확장할 때는 각 앱의 `app_namespace` 값과 기존 운영 보드 데이터를 무중단 백필(Backfill)하는 별도의 승인된 마이그레이션 계획서를 수립한 뒤 진행해야 합니다.
