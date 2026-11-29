/**
 * 기준 이미지 탐색·장면 연결 규칙 + Native Messaging 크기 한도 방어 테스트.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadTS } from './load-ts.mjs';

const root = resolve(import.meta.dirname, '..');
const { DEFAULT_BRIEF, makeProject } = loadTS(join(root, 'src/shared/workflow.ts'));
const { findSceneReferenceImage, isSceneImageAsset, linkSceneMediaAsset } = loadTS(join(root, 'src/shared/reference-image.ts'));
const {
  encodeReferenceImageForNativeMessaging,
  REFERENCE_IMAGE_SAFE_BYTES,
  REFERENCE_IMAGE_MAX_BYTES,
  dataUrlByteLength,
  toImageDataUrl
} = loadTS(join(root, 'src/main/gemini/encode-reference-image.ts'));
const { ERROR_GUIDE, makeVideoGenerationPrompt } = loadTS(join(root, 'src/shared/gemini-analysis.ts'));
const { inspectImagePass, planMediaBatch } = loadTS(join(root, 'src/shared/media-batch.ts'));
const { collectProjectSceneImages, computeReferenceSetCacheKey, isReferenceSheetCacheValid, planReferenceSheets } = loadTS(join(root, 'src/shared/reference-sheets.ts'));
const { buildVideoAttachmentsForScene, decodePngBuffer, renderContactSheetPng } = loadTS(join(root, 'src/main/gemini/contact-sheet.ts'));

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

let checks = 0;
async function test(label, fn) {
  try { await fn(); checks++; console.log('PASS', label); }
  catch (e) { console.error('FAIL', label, e); process.exitCode = 1; }
}

function projectWithScene(extra = {}) {
  const p = makeProject('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', { ...DEFAULT_BRIEF, title: '고요한 아침', originalText: '아침', aspectRatio: '16:9' });
  p.scenes = [{
    id: 'S01', title: '아침', narration: '아침', visual: '창가', durationSec: 8, kind: 'video',
    imagePrompt: 'window light', videoPrompt: 'slow pan', negativePrompt: '', assetId: null, status: 'ready',
    ...extra
  }];
  p.assets = [];
  return p;
}

await test('파일 이름 S01_image / S01_gemini 이미지를 장면 기준으로 인식', () => {
  const p = projectWithScene();
  const img = { id: 'img1', kind: 'image', name: 'S01_image.png', relativePath: 'assets/image/S01_image.png', bytes: 12, importedAt: '2026-11-26T00:00:00.000Z' };
  const gem = { id: 'img2', kind: 'image', name: 'S01_gemini_ab12.png', relativePath: 'assets/image/S01_gemini_ab12.png', bytes: 12, importedAt: '2026-11-26T01:00:00.000Z' };
  const other = { id: 'img3', kind: 'image', name: 'S02_image.png', relativePath: 'assets/image/S02_image.png', bytes: 12, importedAt: '2026-11-26T02:00:00.000Z' };
  assert.equal(isSceneImageAsset(img, 'S01', 0), true);
  assert.equal(isSceneImageAsset(gem, 'S01', 0), true);
  assert.equal(isSceneImageAsset(other, 'S01', 0), false);
  p.assets = [other, gem, img];
  const found = findSceneReferenceImage(p, 'S01');
  assert.equal(found.id, 'img1', '공식 _image 이름을 우선');
});

await test('referenceImageAssetId와 장면 assetId(이미지)를 기준으로 인식하고, 동영상 연결 후에도 유지', () => {
  const p = projectWithScene();
  const img = { id: 'img1', kind: 'image', name: 'S01_image.png', relativePath: 'assets/image/S01_image.png', bytes: 12, importedAt: '2026-11-26T00:00:00.000Z' };
  const vid = { id: 'vid1', kind: 'video', name: 'S01_video.mp4', relativePath: 'assets/video/S01_video.mp4', bytes: 40, importedAt: '2026-11-26T01:00:00.000Z' };
  p.assets = [img];
  p.scenes[0].assetId = img.id;
  assert.equal(findSceneReferenceImage(p, 'S01').id, 'img1');

  const afterVideo = linkSceneMediaAsset(p.scenes[0], vid, [...p.assets, vid]);
  p.scenes[0] = afterVideo;
  p.assets.push(vid);
  assert.equal(afterVideo.assetId, 'vid1');
  assert.equal(afterVideo.referenceImageAssetId, 'img1');
  assert.equal(findSceneReferenceImage(p, 'S01').id, 'img1');

  const img2 = { id: 'img2', kind: 'image', name: 'S01_image_v2.png', relativePath: 'assets/image/S01_image_v2.png', bytes: 12, importedAt: '2026-11-26T02:00:00.000Z' };
  const afterNewImg = linkSceneMediaAsset(p.scenes[0], img2, [...p.assets, img2]);
  assert.equal(afterNewImg.assetId, 'vid1', '이미 연결된 동영상은 유지');
  assert.equal(afterNewImg.referenceImageAssetId, 'img2');
});

await test('makeVideoGenerationPrompt: hasReferenceImage면 첨부 이미지 애니메이션 지시를 포함', () => {
  const p = projectWithScene();
  const plain = makeVideoGenerationPrompt(p, 'S01');
  assert.ok(plain.includes('Generate a short cinematic video'));
  assert.ok(plain.includes('Create and render an actual playable video now in this current conversation'));
  assert.ok(plain.includes('Do not reply with only a description, storyboard, JSON, or instructions.'));
  assert.ok(plain.includes('Do not start a new chat.'));
  assert.equal(plain.includes('Animate the attached reference image'), false);
  const withRef = makeVideoGenerationPrompt(p, 'S01', { hasReferenceImage: true });
  assert.ok(withRef.includes('Animate the attached reference image into a short cinematic video'));
  assert.ok(withRef.includes('Keep the exact characters, art style, composition, and colors from the attached reference image.'));
  assert.ok(withRef.includes('slow pan'));
  assert.ok(ERROR_GUIDE.IMAGE_ATTACH_FAILED.fix.includes('텍스트만으로 동영상 생성'));
});

await test('작은 이미지는 원본 그대로 인코딩하고 원본 파일은 덮어쓰지 않음', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gomo-ref-'));
  const file = join(dir, 'S01_image.png');
  writeFileSync(file, TINY_PNG);
  const before = readFileSync(file);
  const encoded = await encodeReferenceImageForNativeMessaging({ buffer: TINY_PNG, mimeType: 'image/png', name: 'S01_image.png' });
  assert.equal(encoded.resized, false);
  assert.equal(encoded.mimeType, 'image/png');
  assert.equal(encoded.name, 'S01_image.png');
  assert.ok(dataUrlByteLength(encoded.dataUrl) <= REFERENCE_IMAGE_SAFE_BYTES);
  assert.equal(encoded.dataUrl, toImageDataUrl(TINY_PNG, 'image/png'));
  assert.ok(readFileSync(file).equals(before));
  rmSync(dir, { recursive: true, force: true });
});

await test('큰 이미지는 resize로 단계적 축소되어 700KB 이하가 됨', async () => {
  const huge = Buffer.alloc(900 * 1024, 7);
  let calls = 0;
  const encoded = await encodeReferenceImageForNativeMessaging(
    { buffer: huge, mimeType: 'image/png', name: 'S01_image.png' },
    {
      resize: async (_buf, opts) => {
        calls += 1;
        if (calls < 3) return { buffer: Buffer.alloc(800 * 1024, 8), mimeType: 'image/jpeg' };
        return { buffer: Buffer.alloc(80 * 1024, 9), mimeType: 'image/jpeg' };
      }
    }
  );
  assert.equal(encoded.resized, true);
  assert.equal(encoded.mimeType, 'image/jpeg');
  assert.equal(encoded.name, 'S01_image.jpg');
  assert.ok(encoded.bytes <= REFERENCE_IMAGE_SAFE_BYTES);
  assert.ok(encoded.dataUrl.startsWith('data:image/jpeg;base64,'));
  assert.ok(calls >= 3);
  assert.equal(huge[0], 7, '입력 버퍼를 덮어쓰지 않음');
});

await test('줄여도 700KB를 넘으면 전송을 거부하고 원본은 그대로', async () => {
  const huge = Buffer.alloc(900 * 1024, 3);
  await assert.rejects(
    () => encodeReferenceImageForNativeMessaging(
      { buffer: huge, mimeType: 'image/jpeg', name: 'big.jpg' },
      { resize: async () => ({ buffer: Buffer.alloc(800 * 1024, 4), mimeType: 'image/jpeg' }) }
    ),
    /너무 커서/
  );
  assert.equal(huge[0], 3);
});

await test('resize 없이 안전 상한을 넘으면 거부', async () => {
  const huge = Buffer.alloc(900 * 1024, 1);
  const dataUrl = toImageDataUrl(huge, 'image/jpeg');
  assert.ok(dataUrlByteLength(dataUrl) > REFERENCE_IMAGE_MAX_BYTES);
  await assert.rejects(
    () => encodeReferenceImageForNativeMessaging({ buffer: huge, mimeType: 'image/jpeg', name: 'big.jpg' }),
    /너무 큽니다/
  );
});

await test('[이미지, 영상, 이미지, 영상, 이미지] 순서: 이미지 5건(S02/S04는 기준 이미지) 완료 후에만 영상 2건 계획 및 빈 이미지 프롬프트 허점 차단', () => {
  const p = makeProject('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', { ...DEFAULT_BRIEF, title: '시나리오 순서 테스트', originalText: '본문', aspectRatio: '16:9' });
  const kinds = ['image', 'video', 'image', 'video', 'image'];
  p.scenes = kinds.map((k, idx) => {
    const id = `S0${idx + 1}`;
    return {
      id,
      title: `장면 ${id}`,
      narration: '본문',
      visual: '묘사',
      durationSec: 6,
      kind: k,
      imagePrompt: `img prompt ${id}`,
      videoPrompt: k === 'video' ? `vid prompt ${id}` : '',
      negativePrompt: '',
      assetId: null,
      status: 'ready'
    };
  });
  const plan = planMediaBatch(p, { music: false });
  assert.deepEqual(
    plan.map(s => `${s.kind}:${s.sceneId}`),
    ['image:S01', 'reference:S02', 'image:S03', 'reference:S04', 'image:S05', 'video:S02', 'video:S04']
  );

  // S04(영상 장면)의 imagePrompt가 비어 있어도 기준 이미지가 없으면 inspectImagePass가 차단하고 planMediaBatch도 reference 단계를 누락하지 않음
  p.scenes[3].imagePrompt = '   ';
  const planWithEmptyRefPrompt = planMediaBatch(p, { music: false });
  assert.ok(planWithEmptyRefPrompt.some(s => s.kind === 'reference' && s.sceneId === 'S04'));
  const check = inspectImagePass(p);
  assert.equal(check.ready, false);
  const s04Missing = check.missingScenes.find(m => m.sceneId === 'S04');
  assert.equal(s04Missing.missingReason, 'NO_IMAGE_PROMPT');
});

await test('참조 이미지 1~4장: 개별 참조 + 장면 기준 이미지가 중복 없이 최대 5장 이내로 조립됨', async () => {
  const p = makeProject('cccccccc-cccc-cccc-cccc-cccccccccccc', { ...DEFAULT_BRIEF, title: '4장 이하 개별 참조', originalText: '본문', aspectRatio: '16:9' });
  p.scenes = ['S01', 'S02', 'S03', 'S04'].map((id, i) => ({
    id,
    title: id,
    narration: '본문',
    visual: '묘사',
    durationSec: 5,
    kind: i === 1 ? 'video' : 'image',
    imagePrompt: `img ${id}`,
    videoPrompt: i === 1 ? `vid ${id}` : '',
    negativePrompt: '',
    assetId: `asset-${id}`,
    referenceImageAssetId: `asset-${id}`,
    status: 'complete'
  }));
  p.assets = p.scenes.map(s => ({
    id: `asset-${s.id}`,
    kind: 'image',
    name: `${s.id}_image.png`,
    relativePath: `assets/image/${s.id}_image.png`,
    bytes: TINY_PNG.byteLength,
    importedAt: '2026-11-29T00:00:00.000Z'
  }));

  const plan = planReferenceSheets(p);
  assert.equal(plan.mode, 'individual');
  const built = await buildVideoAttachmentsForScene(p, 'S02', {
    async readAssetBuffer() { return TINY_PNG; },
    async encodeImage(inp) { return encodeReferenceImageForNativeMessaging(inp); }
  });
  assert.equal(built.attachments.length, 4, 'S01, S03, S04 공통 참조 3장 + S02 기준 이미지 1장 = 4장 (중복 제거)');
  assert.ok(built.attachments.length <= 5);
  const last = built.attachments[built.attachments.length - 1];
  assert.equal(last.role, 'scene-reference');
  assert.equal(last.sceneId, 'S02');
  assert.equal(last.name, 'S02_image.png');
});

await test('참조 이미지 5~20장 이상: 모든 이미지를 빠짐없이 포함하는 참조 시트(contact sheet) 생성 + 원본 기준 이미지 별도 첨부 + 캐시 무효화 + 일관성 경고', async () => {
  const p = makeProject('dddddddd-dddd-dddd-dddd-dddddddddddd', { ...DEFAULT_BRIEF, title: '다수 장면 시트', originalText: '본문', aspectRatio: '16:9' });
  // 8장 장면 구성
  p.scenes = Array.from({ length: 8 }, (_, i) => {
    const id = `S${String(i + 1).padStart(2, '0')}`;
    return {
      id,
      title: `장면 ${id}`,
      narration: '본문',
      visual: '묘사',
      durationSec: 5,
      kind: i === 3 ? 'video' : 'image',
      imagePrompt: `img ${id}`,
      videoPrompt: i === 3 ? `vid ${id}` : '',
      negativePrompt: '',
      assetId: `asset-${id}`,
      referenceImageAssetId: `asset-${id}`,
      status: 'complete'
    };
  });
  p.assets = p.scenes.map(s => ({
    id: `asset-${s.id}`,
    kind: 'image',
    name: `${s.id}_image.png`,
    relativePath: `assets/image/${s.id}_image.png`,
    bytes: TINY_PNG.byteLength,
    importedAt: '2026-11-29T00:00:00.000Z'
  }));

  let savedSheets = [];
  const built = await buildVideoAttachmentsForScene(p, 'S04', {
    async readAssetBuffer() { return TINY_PNG; },
    async encodeImage(inp) { return encodeReferenceImageForNativeMessaging(inp); },
    async saveReferenceSheets(sheets) {
      savedSheets = sheets;
      p.referenceSheets = sheets.map(x => x.record);
    }
  });

  assert.ok(built.sheets.length >= 1 && built.sheets.length <= 4, '참조 시트는 1~4장 생성');
  assert.ok(built.attachments.length <= 5, '총 첨부 이미지 수는 5장 이하');
  const coveredScenes = new Set(built.sheets.flatMap(sh => sh.sceneIds));
  assert.equal(coveredScenes.size, 8, '8개 장면 이미지가 하나도 빠짐없이 시트에 모두 포함되어야 함');
  const sceneRefAtt = built.attachments.find(a => a.role === 'scene-reference');
  assert.ok(sceneRefAtt);
  assert.equal(sceneRefAtt.name, 'S04_image.png');
  assert.equal(p.scenes[3].referenceImageAssetId, 'asset-S04', '원본 referenceImageAssetId가 시트 ID로 바뀌면 안 됨');

  // 생성된 PNG가 실제 유효한 PNG인지 디코딩 확인
  assert.ok(savedSheets.length > 0);
  const decodedSheet = decodePngBuffer(savedSheets[0].buffer);
  assert.ok(decodedSheet && decodedSheet.width > 100 && decodedSheet.height > 100);

  // 캐시 유효성 확인 및 프롬프트 변경 시 캐시 무효화 확인
  assert.equal(isReferenceSheetCacheValid(p), true);
  p.scenes[0].imagePrompt = 'changed prompt invalidates cache';
  assert.equal(isReferenceSheetCacheValid(p), false);

  // 45장 이상(시트당 >9장)일 때 일관성 저하 위험 경고 노출 확인
  const pMany = structuredClone(p);
  pMany.scenes = Array.from({ length: 40 }, (_, i) => {
    const id = `S${String(i + 1).padStart(2, '0')}`;
    return {
      id, title: id, narration: '본문', visual: '묘사', durationSec: 5, kind: i === 0 ? 'video' : 'image',
      imagePrompt: `img ${id}`, videoPrompt: i === 0 ? 'vid' : '', negativePrompt: '',
      assetId: `asset-${id}`, referenceImageAssetId: `asset-${id}`, status: 'complete'
    };
  });
  pMany.assets = pMany.scenes.map(s => ({
    id: `asset-${s.id}`, kind: 'image', name: `${s.id}_image.png`, relativePath: `assets/image/${s.id}_image.png`, bytes: 10, importedAt: ''
  }));
  const planMany = planReferenceSheets(pMany);
  assert.equal(planMany.totalImages, 40);
  assert.equal(planMany.sheetGroups.flat().length, 40, '40장 모두 포함');
  assert.ok(planMany.qualityWarning && planMany.qualityWarning.includes('일관성'), '과밀 시트 경고 노출');
});

console.log(`reference-image tests: ${checks} passed`);
