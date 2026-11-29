import { app, dialog, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { access, cp, copyFile, mkdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import type { AssetKind, Brief, RecentDownloadCandidate, ReferenceSheetRecord, StudioProject, ProjectSummary } from '../shared/types';
import { isEmptyDraft, makeProject, mediaEpoch, summarize, toHandoff, toComposerDraft } from '../shared/workflow';
import { migrateProjectDocument } from '../shared/original-versioning';
import { INTERNAL } from '../shared/brand';
import { bgmFileName, sceneAssetBase, splitExt, versionedFileName } from '../shared/asset-naming';
import { linkSceneMediaAsset } from '../shared/reference-image';
import { collectProjectSceneImages, computeReferenceSetCacheKey, planReferenceSheets } from '../shared/reference-sheets';
import { decodePngBuffer, renderContactSheetPng } from './gemini/contact-sheet';

const projectRegex=/^[0-9a-f-]{36}$/i;
const ensureId=(id:string)=> {if (!projectRegex.test(id)) throw Error('유효하지 않은 작품 ID입니다.');return id;};
export const projectsRoot=()=>join(app.getPath('userData'),'projects');
export const projectDir=(id:string)=>join(projectsRoot(),ensureId(id));
const documentPath=(id:string)=>join(projectDir(id),'project.json');
async function ensureRoot(){await mkdir(projectsRoot(),{recursive:true});}
export function safeName(name:string):string {return name.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/[. ]+$/g,'').slice(0,90)||'untitled';}
export function resolveAssetPath(projectId:string, relative:string):string {
  const root=resolve(projectDir(projectId));
  const full=resolve(root,relative);
  if (!full.startsWith(root+sep) || !relative.startsWith(`assets${sep}`) && !relative.startsWith('assets/')) throw Error('프로젝트 외부 미디어 경로는 허용하지 않습니다.');
  return full;
}
export async function listProjects(includeArchived=false):Promise<ProjectSummary[]>{
  await ensureRoot();
  const { readdir }=await import('node:fs/promises');
  const dirs=await readdir(projectsRoot(),{withFileTypes:true});
  const results:ProjectSummary[]=[];
  for(const dir of dirs){if(!dir.isDirectory()||!projectRegex.test(dir.name))continue;try{const p=await readProject(dir.name);if(includeArchived||!p.archived) results.push(summarize(p));}catch(err){console.error('Project parse failed',dir.name,err);}}
  return results.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
}
export async function readProject(id:string):Promise<StudioProject>{
  const raw=JSON.parse(await readFile(documentPath(id),'utf8')) as StudioProject;
  if(raw.schema!==INTERNAL.projectSchema || raw.id!==id) throw Error('지원하지 않는 프로젝트 형식입니다.');
  return migrateProjectDocument(raw);
}
async function persist(p:StudioProject):Promise<void>{
  const target=documentPath(p.id);
  await mkdir(dirname(target),{recursive:true});
  const temp=target+'.writing-'+randomUUID();
  await writeFile(temp,JSON.stringify(p,null,2),'utf8');
  try { await rename(temp,target); }
  catch(err) { const { unlink }=await import('node:fs/promises'); await copyFile(temp,target);await unlink(temp); }
}
/** 「새 작품」: 입력 창 없이 바로 빈 작품(작성 중)을 만들고, 내용은 작품 정보 화면에서 채운다. */
export async function createProject(brief:Brief):Promise<StudioProject>{
  if(!brief||typeof brief!=='object') throw Error('작품 정보 형식이 올바르지 않습니다.');
  await ensureRoot();const p=makeProject(randomUUID(),brief);
  await mkdir(projectDir(p.id),{recursive:true});await persist(p);return p;
}
export async function saveProject(p:StudioProject):Promise<StudioProject>{
  const current=await readProject(p.id);
  if(p.schema!==INTERNAL.projectSchema || p.revision!==current.revision) throw Error('다른 작업에서 프로젝트가 변경되었습니다. 다시 불러오세요.');
  if(p.id!==current.id || p.createdAt!==current.createdAt) throw Error('프로젝트 고유 정보가 변경되었습니다.');
  // Never let an untrusted renderer rename imported files or invent paths.
  for(const asset of p.assets){ if(!current.assets.some(x=>x.id===asset.id && x.relativePath===asset.relativePath)) throw Error('미디어 파일은 가져오기 기능으로만 등록할 수 있습니다.'); }
  const next:StudioProject={...p,revision:current.revision+1,updatedAt:new Date().toISOString()};
  await persist(next);return next;
}
/** 아무것도 입력하지 않은 작성 중 작품만 지운다. 하나라도 입력했으면 지우지 않는다. */
export async function discardDraftIfEmpty(id:string):Promise<boolean>{
  let p:StudioProject;
  try { p=await readProject(id); } catch { return false; }
  if(!isEmptyDraft(p)) return false;
  await rm(projectDir(id),{recursive:true,force:true});
  return true;
}
/** 앱을 닫는 사이 남은 빈 작품 정리 (시작할 때 한 번) */
export async function cleanupEmptyDrafts():Promise<number>{
  await ensureRoot();
  const { readdir }=await import('node:fs/promises');
  let removed=0;
  for(const dir of await readdir(projectsRoot(),{withFileTypes:true})){
    if(!dir.isDirectory()||!projectRegex.test(dir.name))continue;
    try{ if(await discardDraftIfEmpty(dir.name)) removed++; }catch(err){ console.error('Draft cleanup failed',dir.name,err); }
  }
  return removed;
}
export async function archiveProject(id:string,archive:boolean):Promise<StudioProject>{
  const p=await readProject(id);return saveProject({...p,archived:archive});
}
function kindFromExtension(ext:string):AssetKind|null{
  const e=ext.toLowerCase();if(['.png','.jpg','.jpeg','.webp','.gif','.bmp'].includes(e))return 'image';
  if(['.mp4','.mov','.m4v','.webm','.mkv'].includes(e))return 'video';
  if(['.mp3','.wav','.m4a','.flac','.ogg','.aac'].includes(e))return 'audio';return null;
}

/**
 * 실제 파일 바이트 시그니처(매직 넘버) 및 불완전 다운로드(.crdownload) 여부를 검사한다.
 * - .crdownload, .part, .tmp 확장자는 즉시 거부
 * - image: PNG, JPEG, RIFF/WEBP, GIF87a/89a, BM 헤더 또는 테스트용 최소 바이트 검사
 */
export function verifyMediaFileSignature(buffer: Buffer, kind: AssetKind, filePath?: string): { valid: boolean; detectedMime?: string; reason?: string } {
  if (filePath && /\.(crdownload|part|tmp)$/i.test(filePath)) {
    return { valid: false, reason: '아직 다운로드가 끝나지 않은 임시 파일(.crdownload)입니다.' };
  }
  if (!buffer || buffer.byteLength === 0) {
    return { valid: false, reason: '파일이 비어 있습니다(0 바이트).' };
  }
  if (kind === 'image') {
    if (buffer.byteLength >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
      return { valid: true, detectedMime: 'image/png' };
    }
    if (buffer.byteLength >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return { valid: true, detectedMime: 'image/jpeg' };
    }
    if (buffer.byteLength >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
      return { valid: true, detectedMime: 'image/webp' };
    }
    if (buffer.byteLength >= 6 && (buffer.toString('ascii', 0, 6) === 'GIF87a' || buffer.toString('ascii', 0, 6) === 'GIF89a')) {
      return { valid: true, detectedMime: 'image/gif' };
    }
    if (buffer.byteLength >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d) {
      return { valid: true, detectedMime: 'image/bmp' };
    }
    // HTML 오류 페이지나 텍스트 파일이 .png로 잘못 저장된 경우 차단
    const head = buffer.subarray(0, Math.min(64, buffer.byteLength)).toString('utf8').trim();
    if (/^(<!doctype\s+html|<html|<head|<body|\{"error")/i.test(head)) {
      return { valid: false, reason: '이미지 파일이 아니라 웹 페이지(HTML/JSON) 응답이 저장된 파일입니다.' };
    }
  }
  return { valid: true };
}

/** assets/<kind>/ 안에서 이미 쓰고 있는 파일 이름(디스크 + project.json 참조) */
async function takenNames(p:StudioProject,kind:AssetKind):Promise<Set<string>>{
  const names=new Set<string>();
  for(const a of p.assets){const parts=a.relativePath.split(/[\\/]/);if(parts[1]===kind)names.add(parts.slice(2).join('/'));}
  try{const { readdir }=await import('node:fs/promises');for(const f of await readdir(join(projectDir(p.id),'assets',kind)))names.add(f);}catch{/* 폴더 없음 */}
  return names;
}
/** 겹치지 않는 이름을 골라 새 파일로 쓴다(덮어쓰기 없음: 'wx'). 동시에 같은 이름을 고르면 다음 번호로 다시 시도 */
async function writeNewAssetFile(p:StudioProject,kind:AssetKind,pick:(taken:Set<string>)=>string,write:(destination:string)=>Promise<void>):Promise<{name:string;relative:string}>{
  const taken=await takenNames(p,kind);
  for(let attempt=0;attempt<50;attempt++){
    const name=pick(taken);const relative=`assets/${kind}/${name}`;
    const destination=resolveAssetPath(p.id,relative);await mkdir(dirname(destination),{recursive:true});
    try{await write(destination);return {name,relative};}
    catch(err){if((err as NodeJS.ErrnoException).code==='EEXIST'){taken.add(name);continue;}throw err;}
  }
  throw Error('저장할 파일 이름을 정하지 못했습니다.');
}

/** 주어진 로컬 파일 경로 배열을 프로젝트에 복사·저장하고 targetSceneId가 있으면 첫/선택 미디어를 장면에 연결한다 */
export async function importAssetFilePaths(id: string, filePaths: string[], targetSceneId?: string): Promise<StudioProject | null> {
  const validPaths = (filePaths || []).map(f => String(f || '').trim()).filter(Boolean);
  if (!validPaths.length) return null;
  for (const fp of validPaths) {
    if (/\.(crdownload|part|tmp)$/i.test(fp)) {
      throw new Error('다운로드가 아직 완료되지 않은 파일(.crdownload)은 가져올 수 없습니다. 다운로드가 끝난 뒤 다시 시도해 주세요.');
    }
  }
  const p = await readProject(id);
  const sceneIdx = targetSceneId ? p.scenes.findIndex(sc => sc.id === targetSceneId) : -1;
  // 같은 장면에 여러 파일을 한꺼번에 넣으면 첫 번째 유효 미디어만 연결(또는 단일 선택 권장)
  const forScene = sceneIdx >= 0
    ? validPaths.find(f => { const k = kindFromExtension(extname(f)); return k === 'image' || k === 'video'; })
    : undefined;
  let lastImportedForScene: string | null = null;
  for (const source of validPaths) {
    const kind = kindFromExtension(extname(source));
    if (!kind) continue;
    const rawBuf = await readFile(source);
    const sig = verifyMediaFileSignature(rawBuf, kind, source);
    if (!sig.valid) {
      throw new Error(sig.reason || '유효하지 않은 미디어 파일입니다.');
    }
    const unique = randomUUID();
    const original = basename(source);
    const ext = extname(source).replace(/^\./, '').toLowerCase();
    const pick = source === forScene
      ? (taken: Set<string>) => versionedFileName(sceneAssetBase(p.scenes[sceneIdx].id, sceneIdx, kind), ext, taken)
      : (taken: Set<string>) => { const { base, ext: e } = splitExt(safeName(original)); return versionedFileName(base, e, taken); };
    const { name, relative } = await writeNewAssetFile(p, kind, pick, async dest => { await copyFile(source, dest, fsConstants.COPYFILE_EXCL); });
    const s = await stat(resolveAssetPath(id, relative));
    p.assets.push({ id: unique, kind, name, relativePath: relative, bytes: s.size, importedAt: new Date().toISOString() });
    if (source === forScene) lastImportedForScene = unique;
  }
  if (targetSceneId && lastImportedForScene) {
    const imported = p.assets.find(a => a.id === lastImportedForScene);
    p.scenes = p.scenes.map(sc => {
      if (sc.id !== targetSceneId || !imported) return sc;
      return linkSceneMediaAsset(sc, imported, p.assets);
    });
    // 입력 이미지가 바뀌었으므로 기존 참조 시트 캐시 무효화
    p.referenceSheets = [];
  }
  const next = { ...p, revision: p.revision + 1, updatedAt: new Date().toISOString() };
  await persist(next);
  return next;
}

export async function importAssets(id:string,targetSceneId?:string,expectedKind?:AssetKind):Promise<StudioProject|null>{
  let defaultPath: string | undefined;
  try { defaultPath = app.getPath('downloads'); } catch { defaultPath = undefined; }
  const filters = expectedKind === 'image'
    ? [{ name: '이미지 파일', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }]
    : expectedKind === 'video'
    ? [{ name: '동영상 파일', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv'] }]
    : expectedKind === 'audio'
    ? [{ name: '오디오 파일', extensions: ['mp3', 'wav', 'm4a', 'flac', 'ogg', 'aac'] }]
    : [{ name: '미디어 파일', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'mp4', 'mov', 'm4v', 'webm', 'mkv', 'mp3', 'wav', 'm4a', 'flac', 'ogg', 'aac'] }];
  const properties: Array<'openFile' | 'multiSelections'> = targetSceneId ? ['openFile'] : ['openFile', 'multiSelections'];
  const chosen=await dialog.showOpenDialog({
    title: targetSceneId ? `${targetSceneId} 장면에 연결할 파일 선택` : '이미지·영상·음악 가져오기',
    ...(defaultPath ? { defaultPath } : {}),
    properties,
    filters
  });
  if(chosen.canceled || !chosen.filePaths.length)return null;
  return importAssetFilePaths(id, chosen.filePaths, targetSceneId);
}

/**
 * 사용자 PC의 표준 다운로드 폴더에서 최근 미디어 파일 후보(최대 12개)를 조회한다.
 * - 전체 폴더 감시나 하위 폴더 재귀 탐색을 하지 않고 다운로드 폴더 1단계만 읽는다.
 * - .crdownload 및 0바이트 파일은 제외한다.
 * - Gemini 파일명 패턴(Gemini_Generated_Image, Unnamed, S01 등)이나 최근 생성 파일을 우선 정렬한다.
 */
export async function listRecentDownloads(
  projectId: string,
  opts?: { sceneId?: string; kind?: AssetKind; downloadsDir?: string; limit?: number }
): Promise<RecentDownloadCandidate[]> {
  let dir = opts?.downloadsDir;
  if (!dir) {
    try { dir = app.getPath('downloads'); } catch { return []; }
  }
  if (!dir) return [];
  let entries;
  try {
    const { readdir } = await import('node:fs/promises');
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const targetKind = opts?.kind;
  const sceneId = (opts?.sceneId || '').toLowerCase();
  const candidates: RecentDownloadCandidate[] = [];

  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const name = ent.name;
    if (/\.(crdownload|part|tmp)$/i.test(name)) continue;
    const ext = extname(name).toLowerCase();
    const kind = kindFromExtension(ext);
    if (!kind) continue;
    if (targetKind && kind !== targetKind) continue;
    const fullPath = join(dir, name);
    let st;
    try {
      st = await stat(fullPath);
    } catch {
      continue;
    }
    if (!st.size || st.size <= 0) continue;

    const lower = name.toLowerCase();
    const fromGeminiHint = /(gemini|generated|image_fx|veo|unnamed|download)/i.test(lower);
    const matchedSceneId = sceneId && lower.includes(sceneId) ? opts?.sceneId : undefined;
    // 서버 Last-Modified 헤더(미국/UTC 시각) 때문에 mtimeMs가 실제 다운로드 시각보다 과거로 찍히는 경우를 방어하기 위해
    // 로컬 디스크 생성/변경 시각(birthtimeMs, ctimeMs)과 비교해 가장 최신 로컬 시각을 사용한다.
    const localTimeMs = Math.max(
      Number.isFinite(st.mtimeMs) ? st.mtimeMs : 0,
      Number.isFinite(st.ctimeMs) ? st.ctimeMs : 0,
      Number.isFinite(st.birthtimeMs) ? st.birthtimeMs : 0
    ) || Date.now();
    if (fromGeminiHint && Number.isFinite(st.mtimeMs) && localTimeMs - st.mtimeMs > 30 * 60 * 1000) {
      const fixedDate = new Date(localTimeMs);
      try { await utimes(fullPath, fixedDate, fixedDate); } catch { /* ignore read-only */ }
    }
    // 최근 2시간 이내 파일 및 Gemini 힌트 파일에 가산점
    const ageMin = Math.max(0, (Date.now() - localTimeMs) / 60000);
    const score = (matchedSceneId ? 1000 : 0) + (fromGeminiHint ? 300 : 0) + Math.max(0, 240 - ageMin);

    candidates.push({
      path: fullPath,
      name,
      ext: ext.replace(/^\./, ''),
      kind,
      bytes: st.size,
      mtimeMs: localTimeMs,
      downloadedAt: new Date(localTimeMs).toISOString(),
      fromGeminiHint,
      matchedSceneId,
      score
    });
  }

  candidates.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.mtimeMs - a.mtimeMs);
  const top = candidates.slice(0, opts?.limit ?? 12);

  // 상위 이미지 후보(최대 8개, 15MB 이하 — Gemini 고해상도 PNG 8~10MB 포함)는 선택 편의를 위해 작은 dataUrl 썸네일을 첨부
  for (let i = 0; i < Math.min(8, top.length); i++) {
    const c = top[i];
    if (c.kind === 'image' && c.bytes <= 15 * 1024 * 1024) {
      try {
        const buf = await readFile(c.path);
        const sig = verifyMediaFileSignature(buf, 'image', c.path);
        if (sig.valid) {
          let thumbUrl: string | undefined;
          try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { nativeImage } = require('electron') as typeof import('electron');
            const img = nativeImage.createFromBuffer(buf);
            if (!img.isEmpty()) {
              const resized = img.resize({ width: 160 });
              thumbUrl = resized.toDataURL();
            }
          } catch { /* non-electron test env fallback below */ }
          if (!thumbUrl && c.bytes <= 10 * 1024 * 1024) {
            const mime = sig.detectedMime || (c.ext === 'jpg' || c.ext === 'jpeg' ? 'image/jpeg' : c.ext === 'webp' ? 'image/webp' : 'image/png');
            thumbUrl = `data:${mime};base64,${buf.toString('base64')}`;
          }
          if (thumbUrl) c.thumbnailDataUrl = thumbUrl;
        }
      } catch { /* ignore thumbnail read error */ }
    }
  }
  return top;
}

/** 프로젝트 공통 스타일 참조 시트 파일들을 디스크에 저장하고 project.referenceSheets 메타데이터를 갱신한다 */
export async function saveReferenceSheetFiles(
  projectId: string,
  sheets: Array<{ record: ReferenceSheetRecord; buffer: Buffer }>
): Promise<StudioProject> {
  const p = await readProject(projectId);
  const records: ReferenceSheetRecord[] = [];
  for (const item of sheets) {
    const full = resolveAssetPath(projectId, item.record.relativePath);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, item.buffer);
    records.push({ ...item.record, bytes: item.buffer.byteLength });
  }
  const next: StudioProject = {
    ...p,
    referenceSheets: records,
    revision: p.revision + 1,
    updatedAt: new Date().toISOString()
  };
  await persist(next);
  return next;
}

/** UI에서 「공통 시각 참조 관리 / 시트 다시 만들기」를 눌렀을 때 참조 시트를 생성·갱신한다 */
export async function buildProjectReferenceSheets(
  projectId: string,
  options?: { force?: boolean; mode?: 'auto' | 'split' | 'selected' | 'quality'; prioritySceneIds?: string[] }
): Promise<{ project: StudioProject; sheets: ReferenceSheetRecord[]; mode: 'individual' | 'sheets'; warning?: string }> {
  const p = await readProject(projectId);
  const entries = collectProjectSceneImages(p);
  const plan = planReferenceSheets(p, {
    mode: options?.mode,
    prioritySceneIds: options?.prioritySceneIds
  });
  if (plan.mode === 'individual') {
    return { project: p, sheets: [], mode: 'individual' };
  }
  const cacheKey = computeReferenceSetCacheKey(p, {
    mode: options?.mode,
    prioritySceneIds: options?.prioritySceneIds
  });
  const existing = (p.referenceSheets || []).filter(s => s.cacheKey === cacheKey);
  if (!options?.force && existing.length === plan.sheetGroups.length && existing.length > 0) {
    return { project: p, sheets: existing, mode: 'sheets', warning: plan.qualityWarning };
  }

  const decodeWithNativeOrPng = (buf: Buffer) => {
    const png = decodePngBuffer(buf);
    if (png) return png;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { nativeImage } = require('electron') as typeof import('electron');
      const img = nativeImage.createFromBuffer(buf);
      if (!img.isEmpty()) {
        const size = img.getSize();
        const bitmap = img.toBitmap();
        if (size.width > 0 && size.height > 0 && bitmap.byteLength === size.width * size.height * 4) {
          // BGRA -> RGBA 변환
          const rgba = new Uint8Array(bitmap.byteLength);
          for (let i = 0; i < bitmap.byteLength; i += 4) {
            rgba[i] = bitmap[i + 2];
            rgba[i + 1] = bitmap[i + 1];
            rgba[i + 2] = bitmap[i];
            rgba[i + 3] = bitmap[i + 3];
          }
          return { width: size.width, height: size.height, data: rgba };
        }
      }
    } catch { /* ignore in non-electron env */ }
    return null;
  };

  const toSave: Array<{ record: ReferenceSheetRecord; buffer: Buffer }> = [];
  for (let sIdx = 0; sIdx < plan.sheetGroups.length; sIdx++) {
    const group = plan.sheetGroups[sIdx];
    const tiles: Array<{ sceneId: string; roleLabel: string; order: number; buffer: Buffer }> = [];
    for (const entry of group) {
      const buf = await readFile(resolveAssetPath(projectId, entry.asset.relativePath));
      tiles.push({
        sceneId: entry.scene.id,
        roleLabel: entry.roleLabel,
        order: entry.sceneIndex + 1,
        buffer: buf
      });
    }
    const rendered = renderContactSheetPng(tiles, {
      sheetIndex: sIdx,
      totalSheets: plan.sheetGroups.length,
      decodeRgba: decodeWithNativeOrPng
    });
    const sheetName = `STYLE_SHEET_${String(sIdx + 1).padStart(2, '0')}_of_${String(plan.sheetGroups.length).padStart(2, '0')}.png`;
    const relativePath = `assets/image/${sheetName}`;
    const record: ReferenceSheetRecord = {
      id: `sheet-${cacheKey.slice(0, 8)}-${sIdx + 1}`,
      name: sheetName,
      relativePath,
      mimeType: 'image/png',
      bytes: rendered.buffer.byteLength,
      createdAt: new Date().toISOString(),
      sceneIds: group.map(g => g.scene.id),
      assetIds: group.map(g => g.asset.id),
      cacheKey,
      sheetIndex: sIdx,
      totalSheets: plan.sheetGroups.length,
      gridCols: rendered.cols,
      gridRows: rendered.rows,
      qualityWarning: plan.qualityWarning
    };
    toSave.push({ record, buffer: rendered.buffer });
  }
  const savedProject = await saveReferenceSheetFiles(projectId, toSave);
  return {
    project: savedProject,
    sheets: savedProject.referenceSheets || [],
    mode: 'sheets',
    warning: plan.qualityWarning
  };
}

export async function revealReferenceSheet(projectId: string, sheetId: string): Promise<void> {
  const p = await readProject(projectId);
  const sheet = (p.referenceSheets || []).find(s => s.id === sheetId);
  if (!sheet) throw new Error('참조 시트 파일을 찾을 수 없습니다.');
  shell.showItemInFolder(resolveAssetPath(projectId, sheet.relativePath));
}

function extFromMediaMime(kind: AssetKind, mime?: string): string {
  const m = (mime || '').toLowerCase();
  if (kind === 'video') {
    if (m.includes('webm')) return 'webm';
    if (m.includes('quicktime') || m.includes('mov')) return 'mov';
    if (m.includes('mkv') || m.includes('matroska')) return 'mkv';
    return 'mp4';
  }
  if (kind === 'audio') {
    if (m.includes('wav')) return 'wav';
    if (m.includes('ogg')) return 'ogg';
    if (m.includes('flac')) return 'flac';
    if (m.includes('aac')) return 'aac';
    if (m.includes('mp4') || m.includes('m4a')) return 'm4a';
    return 'mp3';
  }
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  if (m.includes('webp')) return 'webp';
  if (m.includes('gif')) return 'gif';
  return 'png';
}

const ALLOWED_EXTS_BY_KIND: Record<AssetKind, string[]> = {
  image: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'],
  video: ['mp4', 'mov', 'm4v', 'webm', 'mkv'],
  audio: ['mp3', 'wav', 'm4a', 'flac', 'ogg', 'aac']
};

export function decodeMediaDataUrl(kind: AssetKind, dataUrl: string): { buffer: Buffer; mimeType: string; ext: string } {
  const match = dataUrl.match(/^data:((?:image|video|audio)\/[a-z0-9.+-]+);base64,([\s\S]+)$/i);
  if (!match) {
    throw new Error('유효한 base64 미디어 데이터(data:...) 형식이 아닙니다.');
  }
  const mimeType = match[1].toLowerCase();
  const buffer = Buffer.from(match[2].trim(), 'base64');
  if (!buffer.byteLength) {
    throw new Error('디코딩된 미디어 데이터가 비어 있습니다.');
  }
  return { buffer, mimeType, ext: extFromMediaMime(kind, mimeType) };
}

export function decodeImageDataUrl(dataUrl: string): { buffer: Buffer; mimeType: string; ext: string } {
  return decodeMediaDataUrl('image', dataUrl);
}

/**
 * Phase 5 공용: Gemini에서 생성된 이미지·동영상·배경음악 파일을 프로젝트 내부 `assets/<kind>/` 하위에 저장한다.
 * - image / video: sceneId 필수, 저장 후 장면에 연결(영상 장면의 기준 이미지는 동영상이 생겨도 유지)
 * - audio (배경음악): 장면에는 연결하지 않고 project.assets에만 추가 (최종 편집안 BGM 선택 목록에 표시)
 */
export async function saveGeneratedMediaAsset(
  projectId: string,
  kind: AssetKind,
  input: { sceneId?: string; imageDataUrl?: string; mediaDataUrl?: string; downloadPath?: string; mimeType?: string; /** 생성을 요청한 시각: 그 뒤 기획이 바뀌었으면 장면에 연결하지 않고 보관함에만 저장 */ requestedAt?: string }
): Promise<{ project: StudioProject; asset: import('../shared/types').MediaAsset; linked: boolean }> {
  const p = await readProject(projectId);
  let sceneIdx = -1;
  if (kind === 'image' || kind === 'video') {
    if (!input.sceneId) throw new Error('장면 ID(sceneId)가 필요합니다.');
    sceneIdx = p.scenes.findIndex(s => s.id === input.sceneId);
    if (sceneIdx < 0) throw new Error(`장면(${input.sceneId})을 찾을 수 없습니다.`);
  }

  let buffer: Buffer;
  let ext = extFromMediaMime(kind, input.mimeType);
  const dataUrl = input.mediaDataUrl || input.imageDataUrl;

  if (dataUrl && /^data:(?:image|video|audio)\//i.test(dataUrl)) {
    const decoded = decodeMediaDataUrl(kind, dataUrl);
    buffer = decoded.buffer;
    ext = decoded.ext;
  } else if (input.downloadPath) {
    if (/\.(crdownload|part|tmp)$/i.test(input.downloadPath)) {
      throw new Error('다운로드된 파일을 읽지 못했습니다: 아직 다운로드 중인 임시 파일(.crdownload)입니다.');
    }
    // Chrome 다운로드 완료 직후 Windows 파일 잠금(.crdownload 이름 변경 등)이 잠깐 남을 수 있어 짧게 재시도
    let readBuf: Buffer | null = null;
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        readBuf = await readFile(input.downloadPath);
        if (readBuf.byteLength > 0) break;
      } catch (e) {
        lastErr = e;
      }
      await new Promise(r => setTimeout(r, 120));
    }
    if (!readBuf || !readBuf.byteLength) {
      throw new Error(
        `다운로드된 파일을 읽지 못했습니다: ${lastErr instanceof Error ? lastErr.message : '파일이 비어 있거나 접근할 수 없습니다.'}`
      );
    }
    const sig = verifyMediaFileSignature(readBuf, kind, input.downloadPath);
    if (!sig.valid) {
      throw new Error(`다운로드된 파일 시그니처 검증 실패: ${sig.reason}`);
    }
    // Gemini 서버의 Last-Modified 헤더(미국/UTC 시각)가 다운로드 파일 mtime으로 기록된 경우 현재 우리나라 로컬 시각으로 갱신
    const nowLocal = new Date();
    try { await utimes(input.downloadPath, nowLocal, nowLocal); } catch { /* ignore */ }
    buffer = readBuf;
    const pathExt = extname(input.downloadPath).replace(/^\./, '').toLowerCase();
    if (ALLOWED_EXTS_BY_KIND[kind].includes(pathExt)) {
      ext = pathExt === 'jpeg' ? 'jpg' : pathExt;
    }
  } else {
    throw new Error('생성된 미디어 데이터가 없습니다.');
  }

  const unique = randomUUID();
  // 다른 프로그램에서도 알아보도록: S04_image.png · S04_video.mp4 · BGM_01.mp3 (겹치면 _v2 — 기존 파일은 덮어쓰지 않음)
  const { name, relative } = await writeNewAssetFile(
    p,
    kind,
    (taken) => kind === 'audio' ? bgmFileName(ext, taken) : versionedFileName(sceneAssetBase(p.scenes[sceneIdx]?.id, sceneIdx, kind), ext, taken),
    (destination) => writeFile(destination, buffer, { flag: 'wx' })
  );

  const importedAt = new Date().toISOString();
  const asset: import('../shared/types').MediaAsset = {
    id: unique,
    kind,
    name,
    relativePath: relative,
    bytes: buffer.byteLength,
    importedAt
  };

  const stale = !!input.requestedAt && sceneIdx >= 0 && input.requestedAt < mediaEpoch(p);
  const nextScenes =
    sceneIdx >= 0 && !stale
      ? p.scenes.map((s, idx) => (idx === sceneIdx ? linkSceneMediaAsset(s, asset, [...p.assets, asset]) : s))
      : p.scenes;

  const next: StudioProject = {
    ...p,
    assets: [...p.assets, asset],
    scenes: nextScenes,
    ...(kind === 'image' && !stale ? { referenceSheets: [] } : {}),
    revision: p.revision + 1,
    updatedAt: importedAt
  };
  await persist(next);
  return { project: next, asset, linked: !stale };
}

/** Phase 5 MVP 호환 래퍼: 이미지 생성 저장 */
export async function saveGeneratedImageAsset(
  projectId: string,
  sceneId: string,
  input: { imageDataUrl?: string; downloadPath?: string; mimeType?: string; requestedAt?: string }
): Promise<{ project: StudioProject; asset: import('../shared/types').MediaAsset; linked: boolean }> {
  return saveGeneratedMediaAsset(projectId, 'image', { ...input, sceneId });
}
export async function revealAsset(id:string,assetId:string):Promise<void>{
  const p=await readProject(id);const a=p.assets.find(x=>x.id===assetId);if(!a)throw Error('미디어 항목이 없습니다.');
  shell.showItemInFolder(resolveAssetPath(id,a.relativePath));
}
export async function exportFolder(id:string):Promise<string|null>{
  const p=await readProject(id);
  const picked=await dialog.showOpenDialog({title:'제작 패키지 저장할 폴더',properties:['openDirectory','createDirectory']});
  if(picked.canceled || !picked.filePaths.length)return null;
  const output=join(picked.filePaths[0],`${safeName(p.brief.title)}_${p.id.slice(0,8)}`);
  // New destination only. Never overwrite another project export.
  const {access}=await import('node:fs/promises');try{await access(output);throw Error('같은 이름의 내보내기 폴더가 이미 있습니다. 다른 위치를 선택해 주세요.');}catch(err){if ((err as NodeJS.ErrnoException).code!=='ENOENT')throw err;}
  await cp(projectDir(id),output,{recursive:true,errorOnExist:true,force:false});
  await writeFile(join(output,'gomo-handoff.json'),JSON.stringify(toHandoff(p),null,2),'utf8');
  const composer=toComposerDraft(p);
  if(composer){
    await writeFile(join(output,'composer_project.json'),JSON.stringify(composer.project,null,2),'utf8');
    await writeFile(join(output,'captions.srt'),composer.srt,'utf8');
  }
  await writeFile(join(output,'README_더빙프로그램_연결.txt'),
    `고모 창작실 제작 패키지\r\n\r\n작품: ${p.brief.title}\r\n\r\n이 폴더의 gomo-handoff.json은 편집 설계를 위한 교환 데이터입니다.\r\ngomo-handoff.json은 별도 교환 포맷입니다.\r\n${composer?'composer_project.json과 captions.srt는 영상 합성기(version 2)용 호환 초안입니다. 설치된 더빙 프로그램에서 실제로 열리는지 확인 후 사용하세요.\r\n\r\n[화면 효과 gomo.effects.v1]\r\n한 장면(같은 이미지)을 여러 샷 클립으로 나눴습니다. 같은 장면의 클립은 scene_id가 같고 shot_index로 순서를 표시합니다.\r\n- motion / motion_strength / motion_focus: 확대·축소·좌우상하 이동·초점 다가가기(켄 번스)\r\n- overlay / overlay_strength: 빛줄기·반짝임·안개·별빛 같은 분위기 효과\r\n- tone: 색감(따뜻하게·노을·밤 등)\r\n- transition.type: FFmpeg xfade 이름(fade, fadeblack, fadewhite, circleopen, slideleft 등)\r\n자막(subtitle.items)은 원문을 줄 단위로 나눠 시간을 배분했습니다.\r\n편집 프로그램이 아직 모르는 필드는 무시해도 영상은 만들어집니다.':'아직 미디어 또는 편집안이 완비되지 않아 composer_project.json은 생성하지 않았습니다. 준비 완료 후 다시 내보내 주세요.'}\r\n원문·제작 정보는 project.json에서 확인할 수 있습니다.\r\n`, 'utf8');
  return output;
}

/** 다른 PC에서 내보낸 제작 패키지(또는 작품 폴더)를 가져와 로컬 작품 목록에 추가한다.
 *  project.json + assets/ 만 복사한다. 같은 ID가 이미 있으면 새 ID를 부여해 복사본으로 가져온다.
 */
export async function importProject(): Promise<StudioProject | null> {
  const picked = await dialog.showOpenDialog({
    title: '제작 패키지 또는 작품 폴더 가져오기',
    properties: ['openDirectory'],
    buttonLabel: '가져오기'
  });
  if (picked.canceled || !picked.filePaths.length) return null;
  const source = picked.filePaths[0];
  const jsonPath = join(source, 'project.json');
  try {
    await access(jsonPath);
  } catch {
    throw new Error('선택한 폴더에 project.json이 없습니다.\n제작 패키지 폴더 또는 작품 폴더를 선택해 주세요.');
  }
  let raw: StudioProject;
  try {
    raw = JSON.parse(await readFile(jsonPath, 'utf8')) as StudioProject;
  } catch {
    throw new Error('project.json을 읽을 수 없습니다. 파일이 손상되었거나 형식이 올바르지 않습니다.');
  }
  if (!raw || raw.schema !== INTERNAL.projectSchema || typeof raw.id !== 'string' || !projectRegex.test(raw.id)) {
    throw new Error('지원하지 않는 프로젝트 형식입니다. 이 창작실에서 내보낸 패키지인지 확인해 주세요.');
  }

  await ensureRoot();
  let id = raw.id;
  let renamed = false;
  try {
    await access(projectDir(id));
    // 이미 같은 ID의 작품이 있으면 새 ID로 복사본 생성
    id = randomUUID();
    renamed = true;
  } catch {
    // 존재하지 않음 — 원래 ID 사용
  }

  const target = projectDir(id);
  await mkdir(target, { recursive: true });

  // assets/ 가 있으면 복사
  const assetsSrc = join(source, 'assets');
  try {
    await access(assetsSrc);
    await cp(assetsSrc, join(target, 'assets'), { recursive: true });
  } catch {
    // assets 없음 — 텍스트만 있는 작품도 허용
  }

  const now = new Date().toISOString();
  const toSave: StudioProject = {
    ...raw,
    id,
    revision: (raw.revision || 0) + 1,
    updatedAt: now,
    archived: false
  };
  const migrated = migrateProjectDocument(toSave);
  await persist(migrated);
  return migrated;
}
