# 브랜드 (고모 창작실 / 누니 창작실)

기본은 **누니 창작실**이고, 옵션 `gomo` 를 주면 **고모 창작실**로 실행·빌드합니다.

## 구조

- `src/shared/brand.ts` — `BRANDS` 표와 `BRAND_ID` / `BRAND`. 빌드 때 `__BRAND_ID__` 로 결정.
- `scripts/brand.mjs` — 명령과 브랜드 옵션을 받아 `BRAND_ID` 환경변수를 주고 실행.
- `resources/brands/{gomo,nuni}/` — 아이콘 (app.png, app.ico, app-icon.svg).
- `src/renderer/assets/brand-logo-{gomo,nuni}.svg` — 상단 로고.

## 식별자

| | 고모 창작실 | 누니 창작실 |
|---|---|---|
| appId | `com.gomoworkshop.creator` | `com.nunistudio.creator` |
| 저장 폴더 | `creator-workspace` | `nuni-creator-workspace` |
| 아이콘 | `resources/brands/gomo/` | `resources/brands/nuni/` |

고모는 기존 경로를 그대로 씁니다. 누니는 `app.setName` 으로 저장 폴더를 분리합니다.

작품 파일 형식(`project.json`, 패키지)은 두 브랜드가 같습니다.

## 사용

```bash
npm run dev            # 누니
npm run dev -- gomo    # 고모
npm run build -- gomo
npm run dist:win -- gomo
```
