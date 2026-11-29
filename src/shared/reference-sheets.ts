/**
 * 새 Gemini 동영상 대화를 위한 공통 스타일 참조 세트(Contact Sheet / 개별 참조 목록) 계획 로직 (Main·Renderer 공용 순수 모듈).
 *
 * Google 공식 Gemini 동영상 생성 제한(2026-11-29 기준):
 *  - 동영상 생성 프롬프트당 최대 5장의 이미지와 1개의 영상을 업로드할 수 있다.
 *  - 완성 이미지(이미지 장면 + 영상 장면 기준 이미지)가 4장 이하이면:
 *      공통 참조 이미지 최대 4장 + 이번 동영상 장면의 원본 기준 이미지 1장 (중복 제거, 총 5장 이하)
 *  - 완성 이미지가 5장 이상이면:
 *      모든 이미지가 포함된 '공통 참조 시트(contact sheet)'를 1~4장 생성 + 이번 장면 원본 기준 이미지 1장 별도 첨부 (총 5장 이하)
 *  - 우선순위: scene-reference > character-reference > style-sheet
 *  - 참조 시트는 원본 파일을 덮어쓰지 않고 프로젝트 내부 참조 자료로만 재활용하며, 입력이 바뀌면 캐시를 무효화한다.
 */
import type { MediaAsset, Scene, StudioProject } from './types';
import { findSceneReferenceImage } from './reference-image';

export const GEMINI_VIDEO_MAX_IMAGES = 5;
export const GEMINI_STYLE_MAX_SLOTS = 4; // 5장 중 1장은 반드시 해당 장면의 원본 기준 이미지(scene-reference)

export interface SceneImageEntry {
  scene: Scene;
  sceneIndex: number;
  asset: MediaAsset;
  roleLabel: string;
}

/** 브라우저·Node 공용 결정론적 64-bit FNV-1a 해시 문자열 (24자) */
export function deterministicHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  let h3 = 0x811c9dc5 ^ 0x85ebca6b;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c; h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c ^ (i & 0xff); h2 = Math.imul(h2, 0x01000193) >>> 0;
    h3 ^= (c << 3) ^ i; h3 = Math.imul(h3, 0x01000193) >>> 0;
  }
  return (
    h1.toString(16).padStart(8, '0') +
    h2.toString(16).padStart(8, '0') +
    h3.toString(16).padStart(8, '0')
  ).slice(0, 24);
}

/** 작품의 모든 장면에서 완성된 이미지(이미지 장면의 asset 또는 동영상 장면의 기준 이미지)를 시나리오 순서대로 수집 */
export function collectProjectSceneImages(project: StudioProject): SceneImageEntry[] {
  const out: SceneImageEntry[] = [];
  project.scenes.forEach((scene, idx) => {
    let asset: MediaAsset | null = null;
    if (scene.kind === 'image') {
      const linked = scene.assetId ? project.assets.find(a => a.id === scene.assetId && a.kind === 'image') || null : null;
      asset = linked || findSceneReferenceImage(project, scene.id);
    } else {
      asset = findSceneReferenceImage(project, scene.id);
    }
    if (asset && asset.kind === 'image') {
      out.push({
        scene,
        sceneIndex: idx,
        asset,
        roleLabel: scene.kind === 'video' ? `${scene.id} VIDEO REF` : `${scene.id} IMAGE`
      });
    }
  });
  return out;
}

/** 입력 이미지·프롬프트·화풍 선택이 바뀌면 참조 시트 캐시를 무효화하기 위한 해시 키 */
export function computeReferenceSetCacheKey(
  project: StudioProject,
  opts?: { mode?: string; prioritySceneIds?: string[] }
): string {
  const entries = collectProjectSceneImages(project);
  const sig = JSON.stringify({
    aspectRatio: project.brief?.aspectRatio || '16:9',
    styleId: project.selection?.styleId || '',
    directionId: project.selection?.directionId || '',
    visualBible: project.analysis?.visualBible || null,
    mode: opts?.mode || 'auto',
    prioritySceneIds: opts?.prioritySceneIds || [],
    items: entries.map(e => ({
      sceneId: e.scene.id,
      kind: e.scene.kind,
      assetId: e.asset.id,
      name: e.asset.name,
      bytes: e.asset.bytes,
      importedAt: e.asset.importedAt,
      imagePrompt: e.scene.imagePrompt
    }))
  });
  return deterministicHash(sig);
}

export function isReferenceSheetCacheValid(
  project: StudioProject,
  opts?: { mode?: string; prioritySceneIds?: string[] }
): boolean {
  const entries = collectProjectSceneImages(project);
  if (entries.length < 5) return true;
  const sheets = project.referenceSheets || [];
  if (!sheets.length) return false;
  const key = computeReferenceSetCacheKey(project, opts);
  if (sheets.some(s => s.cacheKey !== key)) return false;
  const covered = new Set(sheets.flatMap(s => s.sceneIds));
  return entries.every(e => covered.has(e.scene.id));
}

export interface SheetLayoutPlan {
  mode: 'individual' | 'sheets';
  totalImages: number;
  sheetGroups: SceneImageEntry[][];
  characterEntries: SceneImageEntry[];
  qualityWarning?: string;
}

/**
 * 완성 이미지 수와 사용자 옵션에 따라 첨부 구성을 계획한다.
 * - 1~4장: 개별 첨부 모드 (공통 참조 최대 4장 + 장면 기준 이미지 1장, 중복 시 통합)
 * - 5장 이상: 모든 이미지를 빠짐없이 1~4장의 참조 시트(contact sheet)로 분할 배치 + 장면 기준 이미지 1장 별도 첨부
 */
export function planReferenceSheets(
  project: StudioProject,
  opts?: {
    mode?: 'auto' | 'split' | 'selected' | 'quality';
    prioritySceneIds?: string[];
    maxAttachments?: number;
  }
): SheetLayoutPlan {
  const entries = collectProjectSceneImages(project);
  const maxTotal = Math.max(2, Math.min(GEMINI_VIDEO_MAX_IMAGES, opts?.maxAttachments ?? GEMINI_VIDEO_MAX_IMAGES));
  const maxStyleSlots = maxTotal - 1; // 1장은 반드시 해당 장면의 원본 기준 이미지

  if (entries.length <= maxStyleSlots) {
    return {
      mode: 'individual',
      totalImages: entries.length,
      sheetGroups: [],
      characterEntries: []
    };
  }

  const priorityIds = (opts?.prioritySceneIds || []).filter(id => entries.some(e => e.scene.id === id));
  const characterEntries: SceneImageEntry[] = [];
  if (priorityIds.length > 0) {
    const maxCharSlots = Math.min(priorityIds.length, Math.max(0, maxStyleSlots - 1));
    for (let i = 0; i < maxCharSlots; i++) {
      const found = entries.find(e => e.scene.id === priorityIds[i]);
      if (found) characterEntries.push(found);
    }
  }

  const availableSheetSlots = Math.max(1, maxStyleSlots - characterEntries.length);
  const idealPerSheet = opts?.mode === 'quality' ? 4 : opts?.mode === 'split' ? Math.max(2, Math.ceil(entries.length / availableSheetSlots)) : 6;
  const sheetCount = Math.min(availableSheetSlots, Math.max(1, Math.ceil(entries.length / idealPerSheet)));
  const perSheet = Math.ceil(entries.length / sheetCount);

  const sheetGroups: SceneImageEntry[][] = [];
  for (let i = 0; i < entries.length; i += perSheet) {
    sheetGroups.push(entries.slice(i, i + perSheet));
  }

  let qualityWarning: string | undefined;
  const maxInAnySheet = Math.max(0, ...sheetGroups.map(g => g.length));
  if (maxInAnySheet > 9) {
    qualityWarning = `참조 시트 1장에 최대 ${maxInAnySheet}장의 장면이 배치되어 세부 묘사 일관성이 저하될 위험이 있습니다. [시트 분할(${availableSheetSlots}장)] 또는 [주요 참조 선택 / 품질 우선 모드]를 선택할 수 있습니다. (기본값: 전체 ${entries.length}장 모두 포함)`;
  }

  return {
    mode: 'sheets',
    totalImages: entries.length,
    sheetGroups,
    characterEntries,
    qualityWarning
  };
}
