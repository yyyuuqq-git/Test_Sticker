# 칭찬 스티커판 (TEST_Stickers) — Android APK & FCM 백그라운드 푸시 가이드

최상위 `TEST_Stickers` 프로젝트는 **Capacitor 9 기반 범용 Android APK (`com.praisesticker.app`)** 애플리케이션으로 구성되어 있으며, 전용 `Test_Sticker` Supabase PostgreSQL 17 서버(`rpskrthnalgccaexawrh`)와 실시간 연동됩니다.

---

## 1. 구현된 핵심 아키텍처 및 기능

1. **신규 사용자 첫 실행 온보딩 및 동일 공유 코드 내 다중 스티커판 (`group_code`)**
   - 앱 첫 실행 시 **공유 코드 입력 화면**을 우선 표시하며, 받은 코드가 없을 경우 **[+ 새로운 코드 생성하기]** 로 새 공유 코드(`STK_...`)와 편집 PIN을 생성합니다.
   - 사이드바의 **[+ 새 스티커판 만들기]** 실행 시 새로운 공유 코드를 발급하지 않고 **기존 공유 코드(`group_code`) 하위에 서브 스티커판(`STK_코드__2`, `STK_코드__3`…)** 을 생성하여, 연결된 모든 기기에서 추가 코드나 PIN 입력 없이 즉시 동기화됩니다.
2. **범용 기본 스티커 8종 + 사용자 지정 이미지 스티커 업로드·변경·동기화**
   - 8종의 내장 벡터(SVG) 기본 스티커와 함께, 휴대폰 갤러리 이미지를 `256×256` 정사각형(`WebP`/`PNG`)으로 자동 최적화하여 `sticker-images` Storage 버킷 및 `public.board_custom_stickers` 테이블에 동기화합니다.
   - **스티커판 설정(`⚙️`) ➔ `🖼️ 스티커` 탭**에서 등록된 사용자 지정 스티커의 이미지 교체(기존에 부착된 슬롯 이미지까지 자동 갱신 및 이전 파일 정리), 이름 수정, 삭제, 기본 선택 스티커 지정이 가능합니다.
3. **배경 테마 색상 변경 (`맞춤 설정` & `0 ~ 255` 색조·채도·값 직접 설정)**
   - 테마 색상 모달에서 **[🎨 색상 변경]** 클릭 시 즉시 **`맞춤 설정`** 탭으로 이동하며, **색조(H) · 채도(S) · 값(V)** 각각을 `0 ~ 255` 숫자 직접 입력과 슬라이더로 정밀 제어할 수 있습니다.
4. **전역 보드 격리 규칙 준수 (`STK_` 양의 화이트리스트 & `stk_` 스토리지 격리)**
   - 오직 `STK_` 접두사 보드 및 정규 서브보드만 허용하는 3단계 양의 화이트리스트를 클라이언트·DB 제약조건·RLS 정책에 이중 적용하여 운영 스티커판(`BON_WOOK_`, `CAT_`, `GUN_`, `CHAEDO_`, `FISH_`, `0427`) 및 운영 DB(`uewhzfktonpasqjnlzhm`)와의 간섭을 원천 차단합니다.
5. **FCM HTTP v1 백그라운드 푸시 & 모바일 네이티브 UX**
   - 비공개 스키마(`app_private.push_device_tokens`)와 Edge Function(`send-fcm-push`)을 통해 앱 종료 상태에서도 고중요도 채널(`praise_sticker_push`)로 푸시 알림을 발송합니다.
   - 물리 '뒤로가기' 계층 제어, 상태 표시줄 색상 실시간 동기화, 소프트 키보드(IME) 중복 리사이즈 방지(`preventDuplicateWebViewImeShrink()`), 앱 재시작 시 편집 세션 영구 유지가 적용되어 있습니다.

---

## 2. 환경 설정 및 보안 파일 (Git 제외 항목)

아래 파일들은 민감 정보 및 로컬 빌드 산출물 보호를 위해 `.gitignore`로 버전 관리에서 제외됩니다:
- `config.js` (`config.example.js`를 복사하여 `Test_Sticker` URL 및 Publishable Key 설정)
- `android/app/google-services.json` (`android/app/google-services.example.json` 참고, 패키지명 `com.praisesticker.app`)
- Supabase Edge Function Secret: `FIREBASE_SERVICE_ACCOUNT_JSON` (Supabase 대시보드 Secrets에 등록)
- 빌드 산출물: `www/`, `*.apk`, `android/app/build/`, `android/local.properties`

---

## 3. 테스트 및 APK 빌드 명령

```powershell
# 1. DB 마이그레이션 · 앱 번들 · 타 앱 격리 자동 검증
npm test
node audit_test_suite.js

# 2. 웹 번들 생성 및 Capacitor Android 동기화
npm run cap:sync

# 3. Android Debug APK 빌드 (Java 21 + Android SDK)
cd android
.\gradlew.bat assembleDebug --no-daemon
```
