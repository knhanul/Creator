/** 브랜드: 「고모 창작실」 또는 「누니 창작실」. 빌드·테스트할 때 정해지며 기본은 누니.
 *  - 빌드 때 electron.vite.config.ts 가 __BRAND_ID__ 를 넣는다 (BRAND_ID=gomo 로 고모, 그 밖은 누니)
 *  - 화면 표시 이름·아이콘·설치 파일 이름만 바뀐다. 프로젝트 파일 형식·저장 형식은 두 브랜드가 같다.
 *  - 고모 창작실은 예전과 같은 식별자(appId·저장 폴더)를 그대로 쓰고, 누니 창작실은 따로 설치·저장된다.
 */
declare const __BRAND_ID__: string | undefined;
export type BrandId = 'gomo' | 'nuni';

export const BRANDS = {
  gomo: {
    id: 'gomo' as const,
    nameKo: '고모 창작실',
    nameEn: 'GOMO Create',
    appName: '고모 창작실',
    suiteKo: '고모 미디어공방',
    suiteEn: 'GOMO Media Workshop',
    mark: 'GOMO',
    tagline: '아이디어에서 장면까지, 하나의 창작 흐름',
    accent: '#ef845e',
    accentHover: '#ff9b76',
    appId: 'com.gomoworkshop.creator',
    storageNamespace: 'creator-workspace',
    iconDir: 'resources/brands/gomo'
  },
  nuni: {
    id: 'nuni' as const,
    nameKo: '누니 창작실',
    nameEn: 'NUNI Create',
    appName: '누니 창작실',
    suiteKo: '누니 미디어공방',
    suiteEn: 'NUNI Media Workshop',
    mark: 'NUNI',
    tagline: '아이디어에서 장면까지, 하나의 창작 흐름',
    accent: '#FC6719',
    accentHover: '#FF7A2E',
    appId: 'com.nunistudio.creator',
    storageNamespace: 'nuni-creator-workspace',
    iconDir: 'resources/brands/nuni'
  }
} as const;

export const BRAND_ID: BrandId = typeof __BRAND_ID__ === 'string' && __BRAND_ID__ === 'gomo' ? 'gomo' : 'nuni';
export const BRAND = BRANDS[BRAND_ID];

/** 작품 파일 형식·내부 스키마는 브랜드와 무관하게 고정. appId 는 고모 기준(기존 설치 호환). */
export const INTERNAL = {
  projectSchema: 'creator.project.v1',
  handoffSchema: 'creator.handoff.v1',
  storageNamespace: 'creator-workspace',
  appId: 'com.gomoworkshop.creator'
} as const;
