/** Change visible brand here. Never use visible branding as project IDs or storage keys. */
export const BRAND = {
  code: 'nuni',
  suiteKo: '누니 미디어공방',
  suiteEn: 'NUNI Media Workshop',
  companyMark: 'NUNI',
  productKo: '누니 창작실',
  productEn: 'NUNI Create',
  tagline: '아이디어에서 장면까지, 하나의 창작 흐름',
  colors: { accent: '#ef845e', accentHover: '#ff9b76', dark: '#121519' }
} as const;
export const INTERNAL = {
  /** These stay stable even after a future GOMO → NUNI rebrand. */
  projectSchema: 'creator.project.v1',
  handoffSchema: 'creator.handoff.v1',
  storageNamespace: 'creator-workspace',
  appId: 'com.gomoworkshop.creator' // changing this requires a Windows install-data migration
} as const;
