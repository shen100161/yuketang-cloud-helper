import type { YktDomainHost } from '@ykt/shared';
import { PDFDocument } from 'pdf-lib';
import { isAndroidNative, nativeHttp, YktNative } from './native-bridge';
import type { LocalCourseItem, LocalCoursewareArchive, LocalCoursewareSlide } from './store';
import { LocalSessionExpiredError } from './ykt-protocol';

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asArr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function asStr(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return '';
}

function asNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function parseIsoTime(v: unknown): string {
  const n = asNum(v);
  if (n && n > 0) {
    const d = new Date(n < 1e12 ? n * 1000 : n);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof v === 'string' && v.trim()) {
    const p = Date.parse(v);
    if (!Number.isNaN(p)) return new Date(p).toISOString();
  }
  return new Date().toISOString();
}

function headersFor(domain: YktDomainHost, sessionId: string): Record<string, string> {
  return {
    Accept: 'application/json, text/plain, */*',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    Origin: `https://${domain}`,
    Referer: `https://${domain}/`,
    xtbz: 'ykt',
    Cookie: `sessionid=${sessionId}`,
  };
}

async function fetchYktJson(domain: YktDomainHost, sessionId: string, path: string): Promise<Record<string, unknown>> {
  const res = await nativeHttp({
    url: `https://${domain}${path}`,
    method: 'GET',
    headers: headersFor(domain, sessionId),
    followRedirects: false,
  });
  if (res.status === 401 || res.status === 403) throw new LocalSessionExpiredError();
  const root = asObj(JSON.parse(res.body || '{}'));
  const code = asNum(root.code);
  const msg = asStr(root.msg);
  if ((code !== null && code !== 0) || root.success === false) {
    if (code === 401 || code === 403 || /未登录|失效|过期|unauthenticated/i.test(msg)) {
      throw new LocalSessionExpiredError();
    }
    throw new Error(`雨课堂暂未返回课件（代码 ${code ?? res.status}）`);
  }
  return asObj(root.data);
}

function extractSlides(data: Record<string, unknown>): LocalCoursewareSlide[] {
  const rawSlides = asArr(data.slides).length > 0 ? asArr(data.slides) : asArr(data.Slides);
  const out: LocalCoursewareSlide[] = [];
  const seen = new Set<string>();
  rawSlides.forEach((raw, idx) => {
    const obj = asObj(raw);
    const cover = (
      asStr(obj.cover) ||
      asStr(obj.Cover) ||
      asStr(obj.thumbnail) ||
      asStr(obj.Thumbnail)
    ).trim();
    if (!cover || !/^https?:\/\//i.test(cover)) return;
    const key = `${idx}:${cover}`;
    if (seen.has(key)) return;
    seen.add(key);

    const prob =
      (obj.problem && typeof obj.problem === 'object' ? asObj(obj.problem) : null) ||
      (obj.Problem && typeof obj.Problem === 'object' ? asObj(obj.Problem) : null);
    const hasProblem = Boolean(
      prob && (prob.problemId !== undefined || prob.ProblemID !== undefined || prob.problemType !== undefined),
    );
    const problemType = prob ? (asNum(prob.problemType) ?? asNum(prob.Type) ?? undefined) : undefined;
    const index = asNum(obj.index) ?? asNum(obj.Index) ?? idx + 1;
    out.push({ index, cover, hasProblem, ...(problemType !== undefined ? { problemType } : {}) });
  });
  return out;
}

async function tryFetchSlides(
  domain: YktDomainHost,
  sessionId: string,
  paths: string[],
): Promise<LocalCoursewareSlide[]> {
  for (const p of paths) {
    try {
      const data = await fetchYktJson(domain, sessionId, p);
      const slides = extractSlides(data);
      if (slides.length > 0) return slides;
    } catch (err) {
      if (err instanceof LocalSessionExpiredError) throw err;
    }
  }
  return [];
}

export async function localFetchCourseHistoryCoursewares(
  domain: YktDomainHost,
  sessionId: string,
  accountId: string,
  course: LocalCourseItem,
): Promise<{ items: LocalCoursewareArchive[]; skippedRestricted: number }> {
  const data = await fetchYktJson(
    domain,
    sessionId,
    `/v2/api/web/logs/learn/${encodeURIComponent(course.classroomId)}?actype=-1&page=0&offset=25&sort=-1`,
  );
  const activities = asArr(data.activities);
  const items: LocalCoursewareArchive[] = [];
  let skippedRestricted = 0;

  for (const rawAct of activities) {
    const act = asObj(rawAct);
    const actType = Number(act.type);
    if (actType !== 2 && actType !== 14) continue;
    const actId = asStr(act.courseware_id).trim() || asStr(act.id).trim();
    if (!actId) continue;
    const baseTitle = asStr(act.title).trim() || (actType === 2 ? '课程推送课件' : '历史课堂课件');
    const capturedAt = parseIsoTime(act.create_time ?? act.start_time ?? act.updated);
    const nowIso = new Date().toISOString();

    if (actType === 2) {
      const slides = await tryFetchSlides(domain, sessionId, [
        `/v2/api/web/cards/detlist/${encodeURIComponent(actId)}?classroom_id=${encodeURIComponent(course.classroomId)}`,
        `/api/v3/lesson/presentation/fetch?presentation_id=${encodeURIComponent(actId)}`,
      ]);
      if (slides.length > 0) {
        items.push({
          id: `cw_${accountId}_PUSH_${actId}`,
          yktAccountId: accountId,
          classroomId: course.classroomId,
          courseName: course.courseName,
          sourceType: 'COURSEWARE_PUSH',
          sourceId: actId,
          title: baseTitle,
          slideCount: slides.length,
          problemCount: slides.filter((s) => s.hasProblem).length,
          previewCover: slides[0]?.cover ?? '',
          slides,
          capturedAt,
          updatedAt: nowIso,
        });
      } else {
        skippedRestricted += 1;
      }
      continue;
    }

    try {
      const summary = await fetchYktJson(
        domain,
        sessionId,
        `/api/v3/lesson-summary/student?lesson_id=${encodeURIComponent(actId)}`,
      );
      const presentations = asArr(summary.presentations);
      if (presentations.length === 0) {
        const direct = extractSlides(summary);
        if (direct.length > 0) {
          items.push({
            id: `cw_${accountId}_HIST_${actId}`,
            yktAccountId: accountId,
            classroomId: course.classroomId,
            courseName: course.courseName,
            sourceType: 'LESSON_HISTORY',
            sourceId: actId,
            title: baseTitle,
            slideCount: direct.length,
            problemCount: direct.filter((s) => s.hasProblem).length,
            previewCover: direct[0]?.cover ?? '',
            slides: direct,
            capturedAt,
            updatedAt: nowIso,
          });
        } else {
          skippedRestricted += 1;
        }
        continue;
      }
      let foundAny = false;
      for (const rawPres of presentations) {
        const pres = asObj(rawPres);
        const presId = asStr(pres.id).trim() || asStr(pres.presentation_id).trim();
        const presTitle = asStr(pres.title).trim() || baseTitle;
        let slides = extractSlides(pres);
        if (slides.length === 0 && presId) {
          slides = await tryFetchSlides(domain, sessionId, [
            `/api/v3/lesson-summary/student/presentation?lesson_id=${encodeURIComponent(actId)}&presentation_id=${encodeURIComponent(presId)}`,
            `/api/v3/lesson/presentation/fetch?presentation_id=${encodeURIComponent(presId)}`,
          ]);
        }
        if (slides.length > 0) {
          foundAny = true;
          const sid = presId ? `${actId}:${presId}` : actId;
          items.push({
            id: `cw_${accountId}_HIST_${sid}`,
            yktAccountId: accountId,
            classroomId: course.classroomId,
            courseName: course.courseName,
            sourceType: 'LESSON_HISTORY',
            sourceId: sid,
            title: presTitle,
            slideCount: slides.length,
            problemCount: slides.filter((s) => s.hasProblem).length,
            previewCover: slides[0]?.cover ?? '',
            slides,
            capturedAt,
            updatedAt: nowIso,
          });
        }
      }
      if (!foundAny) skippedRestricted += 1;
    } catch (err) {
      if (err instanceof LocalSessionExpiredError) throw err;
      skippedRestricted += 1;
    }
  }

  return { items, skippedRestricted };
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function detectImageKind(bytes: Uint8Array): 'png' | 'jpg' | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpg';
  }
  return null;
}

export function sanitizePdfFileName(name: string): string {
  return `${name.replace(/[\\/:*?"<>|\r\n]+/g, '_').trim().slice(0, 72) || 'yuketang_courseware'}.pdf`;
}

export async function localBuildCoursewarePdf(
  slides: LocalCoursewareSlide[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ pdfBytes: Uint8Array; exportedPages: number }> {
  const target = slides.filter((s) => Boolean(s.cover)).slice(0, 300);
  if (target.length === 0) throw new Error('所选范围内没有可导出的课件页面');

  const downloaded: Array<{ kind: 'png' | 'jpg'; bytes: Uint8Array } | null> = new Array(target.length).fill(null);
  let cursor = 0;
  let completed = 0;

  const worker = async () => {
    while (cursor < target.length) {
      const idx = cursor;
      cursor += 1;
      try {
        const res = await nativeHttp({
          url: target[idx]!.cover,
          method: 'GET',
          returnBase64: true,
          followRedirects: true,
        });
        if (res.ok && res.base64) {
          const bytes = base64ToBytes(res.base64);
          const kind = detectImageKind(bytes);
          if (kind) downloaded[idx] = { kind, bytes };
        }
      } catch {
        // skip broken slide
      } finally {
        completed += 1;
        onProgress?.(completed, target.length);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(4, target.length) }, () => worker()));

  const pdfDoc = await PDFDocument.create();
  let exportedPages = 0;
  for (const item of downloaded) {
    if (!item) continue;
    try {
      const img = item.kind === 'png' ? await pdfDoc.embedPng(item.bytes) : await pdfDoc.embedJpg(item.bytes);
      const page = pdfDoc.addPage([img.width, img.height]);
      page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
      exportedPages += 1;
    } catch {
      // skip
    }
  }
  if (exportedPages === 0) throw new Error('课件图片下载失败，无法生成 PDF');
  const pdfBytes = await pdfDoc.save();
  return { pdfBytes, exportedPages };
}

export async function savePdfBytesToDevice(pdfBytes: Uint8Array, fileName: string): Promise<string> {
  const safeName = fileName.endsWith('.pdf') ? fileName : sanitizePdfFileName(fileName);
  if (isAndroidNative()) {
    const res = await YktNative.savePdfToDownloads({
      base64: bytesToBase64(pdfBytes),
      filename: safeName,
    });
    return res.path;
  }
  const blob = new Blob([pdfBytes as unknown as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  return safeName;
}
