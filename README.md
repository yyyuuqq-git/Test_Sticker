# 칭찬스티커 (Test_Sticker) — Supabase PostgreSQL & Local Database Foundation

`Test_Sticker` (`yyyuuqq-git/Test_Sticker`) 저장소는 칭찬스티커판 프로젝트의 **전용 테스트 및 데이터베이스 검증 환경**입니다. 운영 서비스(`sticker`, `uewhzfktonpasqjnlzhm`)와 100% 물리적·논리적으로 격리되어 있습니다.

## 핵심 구성
- **`supabase/migrations/`**: 버전 관리되는 PostgreSQL 17 마이그레이션 4종 (`app_private` 비노출 보안 스키마, 해시 기반 PIN·일회용 삭제 확인 토큰, 불변 감사 로그, 최소 권한 `GRANT` 및 `RLS` 정책)
- **`supabase/seed.sql`**: 합성 테스트 전용 초기 시드 데이터 (`TEST_BOARD_1`, `TEST_BOARD_2`)
- **`supabase/tests/database/`**: pgTAP 데이터베이스 단위·보안 검증 스크립트
- **`src/praise_sticker_db/`**: 환경 분리 가드가 내장된 Python 데이터 접근 계층 (`SQLitePraiseRepository` 기본 백엔드 및 `SupabasePraiseRepository` 연동 계층)
- **`app.js` / `index.html` / `config.example.js`**: 엄격한 양의 화이트리스트(`^TEST_BOARD_[1-9][0-9]*$`), `test_` 브라우저 스토리지 격리, 운영 DB 연결 차단 가드가 적용된 웹 클라이언트
- **`docs/SUPABASE_DATABASE_ARCHITECTURE.md`**: 전체 아키텍처, 데이터 사전, RLS·권한 모델, 마이그레이션·배포·롤백 매뉴얼

## 빠른 검증 실행
```powershell
# 1. PostgreSQL 17 (PGlite WASM) 마이그레이션·RLS·감사 불변성 테스트 및 프론트엔드 격리 테스트
npm test

# 2. Python SQLite/Supabase 리포지토리 테스트, 정적 타입 검사, 린트
uv run pytest
uv run mypy
uv run ruff check src tests/python
```
