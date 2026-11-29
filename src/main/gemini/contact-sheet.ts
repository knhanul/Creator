/**
 * Node.js 전용: 공통 스타일 참조 시트(Contact Sheet) PNG 합성 및 동영상 다중 첨부(attachments[]) 빌더.
 */
import { deflateSync, inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import type {
  GeminiAttachmentPayload,
  ReferenceSheetRecord,
  StudioProject
} from '../../shared/types';
import { findSceneReferenceImage } from '../../shared/reference-image';
import {
  GEMINI_STYLE_MAX_SLOTS,
  GEMINI_VIDEO_MAX_IMAGES,
  collectProjectSceneImages,
  computeReferenceSetCacheKey,
  planReferenceSheets
} from '../../shared/reference-sheets';

export interface RawRgbaImage {
  width: number;
  height: number;
  data: Uint8Array; // RGBA (width * height * 4)
}

const FONT_5X7: Record<string, number[]> = {
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  'A': [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  'B': [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  'C': [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  'D': [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  'E': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  'F': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  'G': [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  'H': [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  'I': [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  'J': [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  'K': [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  'L': [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  'M': [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  'N': [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  'O': [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  'P': [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  'Q': [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  'R': [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  'S': [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  'T': [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  'U': [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  'V': [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  'W': [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  'X': [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  'Y': [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  'Z': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  '#': [0x0a, 0x1f, 0x0a, 0x0a, 0x1f, 0x0a, 0x00],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '_': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f],
  ':': [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00],
  '/': [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
};

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** 8-bit RGB/RGBA/Grayscale PNG 버퍼를 디코딩하여 RawRgbaImage로 반환 (실패 시 null) */
export function decodePngBuffer(buf: Buffer): RawRgbaImage | null {
  try {
    if (!buf || buf.length < 33) return null;
    if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
    let offset = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    const idatChunks: Buffer[] = [];
    let palette: Buffer | null = null;

    while (offset + 8 <= buf.length) {
      const len = buf.readUInt32BE(offset);
      const type = buf.toString('ascii', offset + 4, offset + 8);
      const dataStart = offset + 8;
      const dataEnd = dataStart + len;
      if (dataEnd > buf.length) break;
      if (type === 'IHDR' && len >= 13) {
        width = buf.readUInt32BE(dataStart);
        height = buf.readUInt32BE(dataStart + 4);
        bitDepth = buf[dataStart + 8];
        colorType = buf[dataStart + 9];
        interlace = buf[dataStart + 12];
      } else if (type === 'PLTE') {
        palette = buf.subarray(dataStart, dataEnd);
      } else if (type === 'IDAT') {
        idatChunks.push(buf.subarray(dataStart, dataEnd));
      } else if (type === 'IEND') {
        break;
      }
      offset = dataEnd + 4;
    }

    if (width <= 0 || height <= 0 || bitDepth !== 8 || interlace !== 0 || !idatChunks.length) return null;
    const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 || colorType === 3 ? 1 : 0;
    if (!channels) return null;

    const raw = inflateSync(Buffer.concat(idatChunks));
    const bpp = channels;
    const stride = width * bpp;
    if (raw.length < height * (stride + 1)) return null;

    const recon = new Uint8Array(height * stride);
    let srcIdx = 0;
    for (let y = 0; y < height; y++) {
      const filter = raw[srcIdx++];
      const rowOffset = y * stride;
      const prevOffset = (y - 1) * stride;
      for (let x = 0; x < stride; x++) {
        const byte = raw[srcIdx++];
        const left = x >= bpp ? recon[rowOffset + x - bpp] : 0;
        const up = y > 0 ? recon[prevOffset + x] : 0;
        const upLeft = y > 0 && x >= bpp ? recon[prevOffset + x - bpp] : 0;
        let val = byte;
        if (filter === 1) val = (byte + left) & 0xff;
        else if (filter === 2) val = (byte + up) & 0xff;
        else if (filter === 3) val = (byte + ((left + up) >> 1)) & 0xff;
        else if (filter === 4) val = (byte + paethPredictor(left, up, upLeft)) & 0xff;
        recon[rowOffset + x] = val;
      }
    }

    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const dst = i * 4;
      if (colorType === 6) {
        const s = i * 4;
        rgba[dst] = recon[s];
        rgba[dst + 1] = recon[s + 1];
        rgba[dst + 2] = recon[s + 2];
        rgba[dst + 3] = recon[s + 3];
      } else if (colorType === 2) {
        const s = i * 3;
        rgba[dst] = recon[s];
        rgba[dst + 1] = recon[s + 1];
        rgba[dst + 2] = recon[s + 2];
        rgba[dst + 3] = 255;
      } else if (colorType === 0) {
        const v = recon[i];
        rgba[dst] = v;
        rgba[dst + 1] = v;
        rgba[dst + 2] = v;
        rgba[dst + 3] = 255;
      } else if (colorType === 4) {
        const s = i * 2;
        const v = recon[s];
        rgba[dst] = v;
        rgba[dst + 1] = v;
        rgba[dst + 2] = v;
        rgba[dst + 3] = recon[s + 1];
      } else if (colorType === 3 && palette) {
        const pIdx = recon[i] * 3;
        rgba[dst] = palette[pIdx] ?? 120;
        rgba[dst + 1] = palette[pIdx + 1] ?? 120;
        rgba[dst + 2] = palette[pIdx + 2] ?? 120;
        rgba[dst + 3] = 255;
      }
    }
    return { width, height, data: rgba };
  } catch {
    return null;
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  out.writeUInt32BE(crc, 8 + data.length);
  return out;
}

/** RawRgbaImage를 표준 PNG Buffer로 인코딩한다 */
export function encodePngBuffer(img: RawRgbaImage): Buffer {
  const { width, height, data } = img;
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter: None
    const srcStart = y * stride;
    Buffer.from(data.buffer, data.byteOffset + srcStart, stride).copy(raw, rowStart + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const compressed = deflateSync(raw, { level: 6 });
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function fillRect(canvas: RawRgbaImage, x0: number, y0: number, w: number, h: number, r: number, g: number, b: number, a = 255) {
  const xEnd = Math.min(canvas.width, Math.max(0, x0 + w));
  const yEnd = Math.min(canvas.height, Math.max(0, y0 + h));
  const xStart = Math.max(0, x0);
  const yStart = Math.max(0, y0);
  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      const idx = (y * canvas.width + x) * 4;
      canvas.data[idx] = r;
      canvas.data[idx + 1] = g;
      canvas.data[idx + 2] = b;
      canvas.data[idx + 3] = a;
    }
  }
}

function drawText5x7(canvas: RawRgbaImage, text: string, x0: number, y0: number, scale: number, r: number, g: number, b: number) {
  const upper = String(text || '').toUpperCase();
  let cursorX = x0;
  for (let i = 0; i < upper.length; i++) {
    const ch = upper[i];
    const glyph = FONT_5X7[ch] || FONT_5X7[' '];
    for (let row = 0; row < 7; row++) {
      const bits = glyph[row] || 0;
      for (let col = 0; col < 5; col++) {
        if (bits & (1 << (4 - col))) {
          fillRect(canvas, cursorX + col * scale, y0 + row * scale, scale, scale, r, g, b, 255);
        }
      }
    }
    cursorX += 6 * scale;
  }
}

/** 원본 이미지의 가로세로 비율(aspect ratio)을 훼손하지 않고 여백(letterbox) 안에 맞추어 그린다 */
function blitContain(canvas: RawRgbaImage, src: RawRgbaImage, boxX: number, boxY: number, boxW: number, boxH: number) {
  if (src.width <= 0 || src.height <= 0 || boxW <= 0 || boxH <= 0) return;
  const scale = Math.min(boxW / src.width, boxH / src.height);
  const drawW = Math.max(1, Math.round(src.width * scale));
  const drawH = Math.max(1, Math.round(src.height * scale));
  const offsetX = boxX + Math.floor((boxW - drawW) / 2);
  const offsetY = boxY + Math.floor((boxH - drawH) / 2);

  for (let dy = 0; dy < drawH; dy++) {
    const sy = Math.min(src.height - 1, Math.floor((dy / drawH) * src.height));
    const py = offsetY + dy;
    if (py < 0 || py >= canvas.height) continue;
    for (let dx = 0; dx < drawW; dx++) {
      const sx = Math.min(src.width - 1, Math.floor((dx / drawW) * src.width));
      const px = offsetX + dx;
      if (px < 0 || px >= canvas.width) continue;
      const sIdx = (sy * src.width + sx) * 4;
      const dIdx = (py * canvas.width + px) * 4;
      canvas.data[dIdx] = src.data[sIdx];
      canvas.data[dIdx + 1] = src.data[sIdx + 1];
      canvas.data[dIdx + 2] = src.data[sIdx + 2];
      canvas.data[dIdx + 3] = 255;
    }
  }
}

function fallbackThumbnailFromBuffer(buf: Buffer, index: number): RawRgbaImage {
  const w = 160;
  const h = 90;
  const data = new Uint8Array(w * h * 4);
  const hash = createHash('md5').update(buf).digest();
  const r0 = 70 + (hash[0] % 120);
  const g0 = 70 + (hash[1] % 120);
  const b0 = 70 + (hash[2] % 120);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      data[i] = Math.min(255, r0 + ((x + index * 11) % 35));
      data[i + 1] = Math.min(255, g0 + ((y + index * 7) % 35));
      data[i + 2] = Math.min(255, b0 + ((x + y) % 35));
      data[i + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

export type DecodeRgbaFn = (buf: Buffer) => RawRgbaImage | null;

/**
 * 한 장의 공통 스타일 참조 시트(contact sheet) PNG를 생성한다.
 * - 각 타일 상단에 장면 ID, 역할(IMAGE / VIDEO REF), 순서를 선명하게 스탬프
 * - 원본 이미지 비율을 늘이지 않고 여백(letterbox)을 두어 배치
 * - 작품 원본 파일은 절대 수정하지 않음
 */
export function renderContactSheetPng(
  items: Array<{ sceneId: string; roleLabel: string; order: number; buffer: Buffer }>,
  opts?: {
    sheetIndex?: number;
    totalSheets?: number;
    decodeRgba?: DecodeRgbaFn;
    cellWidth?: number;
    cellHeight?: number;
  }
): { buffer: Buffer; mimeType: 'image/png'; cols: number; rows: number; width: number; height: number } {
  const count = Math.max(1, items.length);
  const cols = count <= 2 ? count : count <= 4 ? 2 : count <= 9 ? 3 : 4;
  const rows = Math.ceil(count / cols);
  const cellW = opts?.cellWidth ?? (cols >= 4 ? 220 : 280);
  const cellH = opts?.cellHeight ?? (cols >= 4 ? 140 : 180);
  const pad = 12;
  const headerH = 26;
  const labelH = 22;

  const width = pad + cols * (cellW + pad);
  const height = headerH + pad + rows * (cellH + labelH + pad);
  const canvas: RawRgbaImage = {
    width,
    height,
    data: new Uint8Array(width * height * 4)
  };

  fillRect(canvas, 0, 0, width, height, 30, 36, 43, 255);
  fillRect(canvas, 0, 0, width, headerH, 43, 53, 66, 255);
  const sheetTitle = `STYLE SHEET ${(opts?.sheetIndex ?? 0) + 1}/${opts?.totalSheets ?? 1} - SCENES: ${items.map(x => x.sceneId).join(' ')}`;
  drawText5x7(canvas, sheetTitle.slice(0, 48), 10, 7, 2, 235, 240, 246);

  items.forEach((item, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = pad + col * (cellW + pad);
    const y = headerH + pad + row * (cellH + labelH + pad);

    fillRect(canvas, x, y, cellW, labelH, 54, 68, 86, 255);
    const labelText = `#${item.order} ${item.roleLabel}`.slice(0, 22);
    drawText5x7(canvas, labelText, x + 6, y + 5, 2, 255, 220, 140);

    const imgBoxY = y + labelH;
    fillRect(canvas, x, imgBoxY, cellW, cellH, 18, 22, 27, 255);

    const decoded = opts?.decodeRgba?.(item.buffer) || decodePngBuffer(item.buffer) || fallbackThumbnailFromBuffer(item.buffer, idx);
    blitContain(canvas, decoded, x + 4, imgBoxY + 4, cellW - 8, cellH - 8);
  });

  return {
    buffer: encodePngBuffer(canvas),
    mimeType: 'image/png',
    cols,
    rows,
    width,
    height
  };
}

/**
 * 동영상 생성 요청에 첨부할 `attachments[]` 목록을 조립한다.
 * - 완성 이미지 4장 이하: 개별 참조 이미지 최대 4장(style-sheet/character-reference 역할) + 이번 장면 기준 이미지 1장(scene-reference)
 * - 완성 이미지 5장 이상: 공통 참조 시트 1~4장(style-sheet) + (선택 캐릭터 원본) + 이번 장면 기준 이미지 1장(scene-reference)
 * - 중복 제거: 이번 장면의 기준 이미지와 동일한 assetId는 공통 개별 참조에서 중복 첨부하지 않고 scene-reference(최우선)로 1번만 첨부
 * - 총 첨부 수는 항상 5장(GEMINI_VIDEO_MAX_IMAGES) 이하로 보장
 */
export async function buildVideoAttachmentsForScene(
  project: StudioProject,
  sceneId: string,
  deps: {
    readAssetBuffer(projectId: string, relativePath: string): Promise<Buffer>;
    encodeImage(input: { buffer: Buffer; mimeType?: string; name?: string }): Promise<{ name: string; mimeType: string; dataUrl: string }>;
    decodeRgba?: DecodeRgbaFn;
    saveReferenceSheets?(sheets: Array<{ record: ReferenceSheetRecord; buffer: Buffer }>): Promise<void>;
  },
  opts?: {
    useReferenceImage?: boolean;
    useStyleSheets?: boolean;
    prioritySceneIds?: string[];
    sheetMode?: 'auto' | 'split' | 'selected' | 'quality';
  }
): Promise<{
  attachments: GeminiAttachmentPayload[];
  sceneReference?: { name: string; mimeType: string; dataUrl: string };
  referenceNames: string[];
  sheets: ReferenceSheetRecord[];
  qualityWarning?: string;
}> {
  if (opts?.useReferenceImage === false) {
    return { attachments: [], referenceNames: [], sheets: [] };
  }

  const refAsset = findSceneReferenceImage(project, sceneId);
  if (!refAsset) {
    return { attachments: [], referenceNames: [], sheets: [] };
  }

  const entries = collectProjectSceneImages(project);
  const plan = planReferenceSheets(project, {
    mode: opts?.sheetMode,
    prioritySceneIds: opts?.prioritySceneIds
  });

  const attachments: GeminiAttachmentPayload[] = [];
  const sheets: ReferenceSheetRecord[] = [];
  const checksumOf = (dataUrl: string) => createHash('sha256').update(dataUrl).digest('hex').slice(0, 16);

  if (opts?.useStyleSheets !== false && entries.length > 1) {
    if (plan.mode === 'individual') {
      const others = entries.filter(e => e.asset.id !== refAsset.id).slice(0, GEMINI_STYLE_MAX_SLOTS);
      const prioritySet = new Set(opts?.prioritySceneIds || []);
      for (const entry of others) {
        const buf = await deps.readAssetBuffer(project.id, entry.asset.relativePath);
        const enc = await deps.encodeImage({ buffer: buf, name: entry.asset.name });
        const role = prioritySet.has(entry.scene.id) ? 'character-reference' : 'style-sheet';
        attachments.push({
          role,
          name: enc.name,
          mimeType: enc.mimeType,
          dataUrl: enc.dataUrl,
          assetId: entry.asset.id,
          sceneId: entry.scene.id,
          checksum: checksumOf(enc.dataUrl),
          order: attachments.length + 1
        });
      }
    } else {
      const cacheKey = computeReferenceSetCacheKey(project, {
        mode: opts?.sheetMode,
        prioritySceneIds: opts?.prioritySceneIds
      });
      const existingSheets = (project.referenceSheets || []).filter(s => s.cacheKey === cacheKey);
      let canReuseCache = existingSheets.length === plan.sheetGroups.length && existingSheets.length > 0;

      if (canReuseCache) {
        for (const sheetRec of existingSheets) {
          try {
            const buf = await deps.readAssetBuffer(project.id, sheetRec.relativePath);
            const enc = await deps.encodeImage({ buffer: buf, mimeType: 'image/png', name: sheetRec.name });
            sheets.push(sheetRec);
            attachments.push({
              role: 'style-sheet',
              name: sheetRec.name,
              mimeType: enc.mimeType,
              dataUrl: enc.dataUrl,
              checksum: checksumOf(enc.dataUrl),
              order: attachments.length + 1
            });
          } catch {
            canReuseCache = false;
            attachments.length = 0;
            sheets.length = 0;
            break;
          }
        }
      }

      if (!canReuseCache) {
        const toSave: Array<{ record: ReferenceSheetRecord; buffer: Buffer }> = [];
        for (let sIdx = 0; sIdx < plan.sheetGroups.length; sIdx++) {
          const group = plan.sheetGroups[sIdx];
          const tileInputs: Array<{ sceneId: string; roleLabel: string; order: number; buffer: Buffer }> = [];
          for (const entry of group) {
            const buf = await deps.readAssetBuffer(project.id, entry.asset.relativePath);
            tileInputs.push({
              sceneId: entry.scene.id,
              roleLabel: entry.roleLabel,
              order: entry.sceneIndex + 1,
              buffer: buf
            });
          }
          const rendered = renderContactSheetPng(tileInputs, {
            sheetIndex: sIdx,
            totalSheets: plan.sheetGroups.length,
            decodeRgba: deps.decodeRgba
          });
          const sheetName = `STYLE_SHEET_${String(sIdx + 1).padStart(2, '0')}_of_${String(plan.sheetGroups.length).padStart(2, '0')}.png`;
          const relativePath = `assets/image/${sheetName}`;
          const rec: ReferenceSheetRecord = {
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
          sheets.push(rec);
          toSave.push({ record: rec, buffer: rendered.buffer });
          const enc = await deps.encodeImage({ buffer: rendered.buffer, mimeType: 'image/png', name: sheetName });
          attachments.push({
            role: 'style-sheet',
            name: sheetName,
            mimeType: enc.mimeType,
            dataUrl: enc.dataUrl,
            checksum: checksumOf(enc.dataUrl),
            order: attachments.length + 1
          });
        }
        if (toSave.length && deps.saveReferenceSheets) {
          try { await deps.saveReferenceSheets(toSave); } catch { /* ignore cache persistence error */ }
        }
      }

      for (const charEntry of plan.characterEntries) {
        if (charEntry.asset.id === refAsset.id) continue;
        if (attachments.length >= GEMINI_STYLE_MAX_SLOTS) break;
        const buf = await deps.readAssetBuffer(project.id, charEntry.asset.relativePath);
        const enc = await deps.encodeImage({ buffer: buf, name: charEntry.asset.name });
        attachments.push({
          role: 'character-reference',
          name: enc.name,
          mimeType: enc.mimeType,
          dataUrl: enc.dataUrl,
          assetId: charEntry.asset.id,
          sceneId: charEntry.scene.id,
          checksum: checksumOf(enc.dataUrl),
          order: attachments.length + 1
        });
      }
    }
  }

  const sceneBuf = await deps.readAssetBuffer(project.id, refAsset.relativePath);
  const sceneEnc = await deps.encodeImage({ buffer: sceneBuf, name: refAsset.name });
  const sceneAttachment: GeminiAttachmentPayload = {
    role: 'scene-reference',
    name: sceneEnc.name,
    mimeType: sceneEnc.mimeType,
    dataUrl: sceneEnc.dataUrl,
    assetId: refAsset.id,
    sceneId,
    checksum: checksumOf(sceneEnc.dataUrl),
    order: attachments.length + 1
  };
  attachments.push(sceneAttachment);

  const referenceNames = attachments.map(a => `${a.name}(${a.role})`);

  return {
    attachments: attachments.slice(0, GEMINI_VIDEO_MAX_IMAGES),
    sceneReference: { name: sceneEnc.name, mimeType: sceneEnc.mimeType, dataUrl: sceneEnc.dataUrl },
    referenceNames,
    sheets,
    qualityWarning: plan.qualityWarning
  };
}

