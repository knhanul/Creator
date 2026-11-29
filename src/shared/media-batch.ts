/**
 * 「미디어 한 번에 만들기」 순서 계획 및 이미지→동영상 2단계 패스 검증.
 *
 * 1) 이미지 먼저(IMAGE_PASS): 이미지 장면 + 동영상 장면의 기준 이미지를 스토리보드 scenes[] 순서대로 같은 Gemini 채팅에서 연달아 만든다(화풍·느낌 유지).
 * 2) 경계 단계(IMAGE_REVIEW / VIDEO_PREP): 모든 장면의 이미지/기준 이미지가 실제로 준비되었는지 검증하고 공통 스타일 참조 세트를 확정한다.
 * 3) 동영상 패스(VIDEO_PASS): Gemini 동영상 도구는 새 채팅을 열므로, 이미지를 다 만든 뒤 공통 참조 + 해당 장면 기준 이미지를 첨부해 시나리오 순서로 만든다.
 * 4) 배경음악 패스(MUSIC_PASS): 마지막(선택).
 *
 * 이미 만든 것은 건너뛰므로, 멈췄다가 「이어서 만들기」를 누르면 남은 것만 다시 계획된다.
 */
import type { MediaAsset, MediaWorkflowPhase, Scene, StudioProject } from './types';
import { findSceneReferenceImage } from './reference-image';
import { getProjectBgmPrompt } from './gemini-analysis';

export type MediaBatchKind = 'image' | 'reference' | 'video' | 'music';
export interface MediaBatchStep { kind: MediaBatchKind; sceneId?: string; label: string }

export const BATCH_KIND_LABEL: Record<MediaBatchKind, string> = { image: '이미지', reference: '기준 이미지', video: '동영상', music: '배경음악' };

export const WORKFLOW_PHASE_LABEL: Record<MediaWorkflowPhase, string> = {
  IMAGE_PASS: '① 이미지 제작',
  IMAGE_REVIEW: '② 이미지 수집·검수',
  VIDEO_PREP: '③ 영상 대화 준비',
  VIDEO_PASS: '④ 동영상 제작',
  MUSIC_PASS: '⑤ 배경음악',
  DONE: '완료'
};

function linkedAsset(p: StudioProject, assetId: string | null | undefined): MediaAsset | undefined {
  return assetId ? p.assets.find(a => a.id === assetId) : undefined;
}

export interface SceneImageCheck {
  sceneId: string;
  title: string;
  sceneKind: 'image' | 'video';
  hasPrompt: boolean;
  asset: MediaAsset | null;
  ready: boolean;
  missingReason?: 'NO_IMAGE_PROMPT' | 'NO_IMAGE_ASSET';
}

export interface ImagePassReadiness {
  ready: boolean;
  totalImageScenes: number;
  completedImageScenes: number;
  totalVideoScenes: number;
  completedVideoReferences: number;
  allSceneImages: Array<{ scene: Scene; asset: MediaAsset }>;
  missingScenes: SceneImageCheck[];
  checks: SceneImageCheck[];
  summaryText: string;
}

/**
 * 이미지 패스 완료 여부 및 영상 패스 진입 가능 여부를 검증한다.
 * - 이미지 장면: image asset 연결 필수
 * - 동영상 장면: referenceImageAssetId(또는 장면 이미지) 필수. imagePrompt가 비어 있어도 기준 이미지가 없으면 누락으로 판정해 영상만 통과하는 허점을 막는다.
 */
export function inspectImagePass(p: StudioProject): ImagePassReadiness {
  const checks: SceneImageCheck[] = [];
  const allSceneImages: Array<{ scene: Scene; asset: MediaAsset }> = [];
  let totalImageScenes = 0;
  let completedImageScenes = 0;
  let totalVideoScenes = 0;
  let completedVideoReferences = 0;

  for (const s of p.scenes) {
    const hasPrompt = !!(s.imagePrompt && s.imagePrompt.trim());
    if (s.kind === 'image') {
      totalImageScenes++;
      const cur = linkedAsset(p, s.assetId);
      const asset = cur?.kind === 'image' ? cur : findSceneReferenceImage(p, s.id);
      const ready = !!asset;
      if (ready && asset) {
        completedImageScenes++;
        allSceneImages.push({ scene: s, asset });
      }
      checks.push({
        sceneId: s.id,
        title: s.title,
        sceneKind: 'image',
        hasPrompt,
        asset: asset || null,
        ready,
        missingReason: ready ? undefined : (hasPrompt ? 'NO_IMAGE_ASSET' : 'NO_IMAGE_PROMPT')
      });
    } else {
      totalVideoScenes++;
      const ref = findSceneReferenceImage(p, s.id);
      const ready = !!ref;
      if (ready && ref) {
        completedVideoReferences++;
        allSceneImages.push({ scene: s, asset: ref });
      }
      checks.push({
        sceneId: s.id,
        title: s.title,
        sceneKind: 'video',
        hasPrompt,
        asset: ref || null,
        ready,
        missingReason: ready ? undefined : (hasPrompt ? 'NO_IMAGE_ASSET' : 'NO_IMAGE_PROMPT')
      });
    }
  }

  const missingScenes = checks.filter(c => !c.ready);
  const ready = p.scenes.length > 0 && missingScenes.length === 0;
  const summaryText = `이미지 ${completedImageScenes}/${totalImageScenes} 완료, 영상 기준 이미지 ${completedVideoReferences}/${totalVideoScenes} 준비됨`;

  return {
    ready,
    totalImageScenes,
    completedImageScenes,
    totalVideoScenes,
    completedVideoReferences,
    allSceneImages,
    missingScenes,
    checks,
    summaryText
  };
}

/**
 * 아직 만들지 않은 미디어를 「이미지(스토리보드 순서) → 동영상(스토리보드 순서) → 배경음악」 순서로 계획한다.
 * 주의: 영상 장면의 imagePrompt가 비어 있어도 기준 이미지가 없으면 reference 단계에 포함하여
 * 이미지 없이 동영상 단계로 바로 넘어가는 허점을 방지한다(allowTextOnlyVideo가 아닐 때).
 */
export function planMediaBatch(p: StudioProject, opts: { music?: boolean; allowTextOnlyVideo?: boolean } = {}): MediaBatchStep[] {
  const images: MediaBatchStep[] = [];
  const videos: MediaBatchStep[] = [];
  for (const s of p.scenes) {
    const cur = linkedAsset(p, s.assetId);
    if (s.kind === 'image') {
      if (!cur || cur.kind !== 'image') {
        if (s.imagePrompt.trim() || !opts.allowTextOnlyVideo) {
          if (s.imagePrompt.trim()) images.push({ kind: 'image', sceneId: s.id, label: `${s.id} 이미지` });
        }
      }
      continue;
    }
    if (cur?.kind === 'video') continue;
    // 동영상 장면: 기준 이미지가 없으면 먼저 이미지 단계에서 만든다.
    // imagePrompt가 비어 있더라도 동영상 프롬프트가 있고 기준 이미지가 없으면(기본 모드) 누락 방지를 위해 reference 단계를 계획한다.
    const hasRef = !!findSceneReferenceImage(p, s.id);
    if (!hasRef) {
      if (s.imagePrompt.trim() || (!opts.allowTextOnlyVideo && s.videoPrompt.trim())) {
        images.push({ kind: 'reference', sceneId: s.id, label: `${s.id} 기준 이미지` });
      }
    }
    if (s.videoPrompt.trim()) videos.push({ kind: 'video', sceneId: s.id, label: `${s.id} 동영상` });
  }
  const steps = [...images, ...videos];
  if (opts.music !== false && getProjectBgmPrompt(p) && !p.assets.some(a => a.kind === 'audio')) steps.push({ kind: 'music', label: '배경음악' });
  return steps;
}

/** 현재 프로젝트 상태에서 미디어 워크플로우 상태 기계 단계를 계산한다. */
export function resolveMediaWorkflowPhase(p: StudioProject, opts: { music?: boolean; videoPrepConfirmed?: boolean } = {}): MediaWorkflowPhase {
  if (!p.scenes.length) return 'IMAGE_PASS';
  const imgPass = inspectImagePass(p);
  if (!imgPass.ready) return 'IMAGE_PASS';
  const remainingVideos = p.scenes.filter(s => s.kind === 'video' && linkedAsset(p, s.assetId)?.kind !== 'video' && !!s.videoPrompt.trim());
  if (remainingVideos.length > 0) {
    if (p.mediaWorkflowPhase === 'VIDEO_PASS' || opts.videoPrepConfirmed) return 'VIDEO_PASS';
    if (p.mediaWorkflowPhase === 'VIDEO_PREP') return 'VIDEO_PREP';
    return 'IMAGE_REVIEW';
  }
  if (opts.music !== false && getProjectBgmPrompt(p) && !p.assets.some(a => a.kind === 'audio')) {
    return 'MUSIC_PASS';
  }
  return 'DONE';
}

/** 장면 카드를 각 장면이 처음 나타나는 미디어 생성 순서대로 정렬한다. */
export function orderScenesByMediaBatch(
  p: StudioProject,
  plan: MediaBatchStep[] = planMediaBatch(p)
): StudioProject['scenes'] {
  const firstPosition = new Map<string, number>();
  plan.forEach((step, index) => {
    if (step.sceneId && !firstPosition.has(step.sceneId)) firstPosition.set(step.sceneId, index);
  });
  return p.scenes
    .map((scene, index) => ({ scene, index, position: firstPosition.get(scene.id) ?? Number.POSITIVE_INFINITY }))
    .sort((a, b) => a.position - b.position || a.index - b.index)
    .map(({ scene }) => scene);
}

/** 계획 요약 (예: 「이미지 4 · 기준 이미지 2 → 동영상 2 → 배경음악」) */
export function describeBatch(steps: MediaBatchStep[]): string {
  const n = (k: MediaBatchKind) => steps.filter(s => s.kind === k).length;
  const first = [n('image') ? `이미지 ${n('image')}` : '', n('reference') ? `기준 이미지 ${n('reference')}` : ''].filter(Boolean).join(' · ');
  return [first, n('video') ? `동영상 ${n('video')}` : '', n('music') ? '배경음악' : ''].filter(Boolean).join(' → ');
}
