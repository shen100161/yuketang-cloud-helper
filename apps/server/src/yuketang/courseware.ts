import type { YktDomainHost } from '@ykt/shared';
import { PDFDocument } from 'pdf-lib';
import type { CoursewareSlideEntry } from '../db/schema.js';
import { assertSafeExternalUrl } from '../security/ssrf.js';
import type { YuketangGateway } from './client.js';
import { checkYktEnvelope } from './protocol.js';
import { YktSessionExpiredError, type YktCourseItem } from './types.js';

export interface DiscoveredCoursewareArchive {
  classroomId: string;
  courseName: string;
  sourceType: 'LESSON_HISTORY' | 'COURSEWARE_PUSH';
  sourceId: string;
  title: string;
  slides: CoursewareSlideEntry[];
  capturedAt: Date;
}

const MAX_ACTIVITIES_PER_COURSE = 25;
const MAX_SLIDES_PER_PDF = 300;
const MAX_SLIDE_BYTES = 12 * 1024 * 1024;
const PDF_DOWNLOAD_CONCURRENCY = 4;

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

function parseTimestamp(value: unknown): Date {
  const n = asNum(value);
  if (n && n > 0) {
    const ms = n < 1e12 ? n * 1000 : n;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return new Date(parsed);
  }
  return new Date();
}

function extractSlidesFromPayload(data: Record<string, unknown>): CoursewareSlideEntry[] {
  const rawSlides = asArr(data.slides).length > 0 ? asArr(data.slides) : asArr(data.Slides);
  const out: CoursewareSlideEntry[] = [];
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

    out.push({
      index,
      cover,
      hasProblem,
      ...(problemType !== undefined ? { problemType } : {}),
    });
  });

  return out;
}

async function tryFetchSlides(
  gateway: YuketangGateway,
  domain: YktDomainHost,
  sessionId: string,
  candidatePaths: string[],
): Promise<CoursewareSlideEntry[]> {
  for (const path of candidatePaths) {
    try {
      const root = await gateway.fetchJsonRaw(domain, sessionId, path);
      const data = checkYktEnvelope(root);
      const slides = extractSlidesFromPayload(data);
      if (slides.length > 0) return slides;
    } catch (err) {
      if (err instanceof YktSessionExpiredError) throw err;
    }
  }
  return [];
}

export async function fetchCourseHistoryCoursewares(
  gateway: YuketangGateway,
  domain: YktDomainHost,
  sessionId: string,
  course: YktCourseItem,
): Promise<{ items: DiscoveredCoursewareArchive[]; skippedRestricted: number }> {
  const path = `/v2/api/web/logs/learn/${encodeURIComponent(course.classroomId)}?actype=-1&page=0&offset=${MAX_ACTIVITIES_PER_COURSE}&sort=-1`;
  const root = await gateway.fetchJsonRaw(domain, sessionId, path);
  const data = checkYktEnvelope(root);
  const activities = asArr(data.activities);

  const items: DiscoveredCoursewareArchive[] = [];
  let skippedRestricted = 0;

  for (const rawAct of activities) {
    const act = asObj(rawAct);
    const actType = Number(act.type);
    if (actType !== 2 && actType !== 14) continue;

    const actId = asStr(act.courseware_id).trim() || asStr(act.id).trim();
    if (!actId) continue;
    const baseTitle = asStr(act.title).trim() || (actType === 2 ? '课程推送课件' : '历史课堂课件');
    const capturedAt = parseTimestamp(act.create_time ?? act.start_time ?? act.updated);

    if (actType === 2) {
      const slides = await tryFetchSlides(gateway, domain, sessionId, [
        `/v2/api/web/cards/detlist/${encodeURIComponent(actId)}?classroom_id=${encodeURIComponent(course.classroomId)}`,
        `/api/v3/lesson/presentation/fetch?presentation_id=${encodeURIComponent(actId)}`,
      ]);
      if (slides.length > 0) {
        items.push({
          classroomId: course.classroomId,
          courseName: course.courseName,
          sourceType: 'COURSEWARE_PUSH',
          sourceId: actId,
          title: baseTitle,
          slides,
          capturedAt,
        });
      } else {
        skippedRestricted += 1;
      }
      continue;
    }

    // actType === 14: 历史授课课堂，先查 lesson-summary 获取本堂课使用的 presentation 列表
    try {
      const summaryRoot = await gateway.fetchJsonRaw(
        domain,
        sessionId,
        `/api/v3/lesson-summary/student?lesson_id=${encodeURIComponent(actId)}`,
      );
      const summaryData = checkYktEnvelope(summaryRoot);
      const presentations = asArr(summaryData.presentations);
      if (presentations.length === 0) {
        // 部分版本 summary 直接包含 slides
        const directSlides = extractSlidesFromPayload(summaryData);
        if (directSlides.length > 0) {
          items.push({
            classroomId: course.classroomId,
            courseName: course.courseName,
            sourceType: 'LESSON_HISTORY',
            sourceId: actId,
            title: baseTitle,
            slides: directSlides,
            capturedAt,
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
        let slides = extractSlidesFromPayload(pres);
        if (slides.length === 0 && presId) {
          slides = await tryFetchSlides(gateway, domain, sessionId, [
            `/api/v3/lesson-summary/student/presentation?lesson_id=${encodeURIComponent(actId)}&presentation_id=${encodeURIComponent(presId)}`,
            `/api/v3/lesson/presentation/fetch?presentation_id=${encodeURIComponent(presId)}`,
          ]);
        }
        if (slides.length > 0) {
          foundAny = true;
          items.push({
            classroomId: course.classroomId,
            courseName: course.courseName,
            sourceType: 'LESSON_HISTORY',
            sourceId: presId ? `${actId}:${presId}` : actId,
            title: presTitle,
            slides,
            capturedAt,
          });
        }
      }
      if (!foundAny) skippedRestricted += 1;
    } catch (err) {
      if (err instanceof YktSessionExpiredError) throw err;
      skippedRestricted += 1;
    }
  }

  return { items, skippedRestricted };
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

export async function buildCoursewarePdfBytes(
  slides: CoursewareSlideEntry[],
  options: { allowHttpForTests?: boolean } = {},
): Promise<{ pdfBytes: Uint8Array; exportedPages: number; skippedPages: number }> {
  const targetSlides = slides.filter((s) => Boolean(s.cover)).slice(0, MAX_SLIDES_PER_PDF);
  if (targetSlides.length === 0) {
    throw new Error('所选范围内没有可导出的课件页面');
  }

  const downloaded: Array<{ kind: 'png' | 'jpg'; bytes: Uint8Array } | null> = new Array(
    targetSlides.length,
  ).fill(null);

  let cursor = 0;
  const worker = async () => {
    while (cursor < targetSlides.length) {
      const i = cursor;
      cursor += 1;
      const slide = targetSlides[i]!;
      try {
        const safeUrl = await assertSafeExternalUrl(slide.cover, {
          allowHttpForTests: options.allowHttpForTests,
        });
        const res = await fetch(safeUrl.toString(), {
          method: 'GET',
          redirect: 'follow',
          signal: AbortSignal.timeout(12_000),
        });
        if (!res.ok) continue;
        const len = Number(res.headers.get('content-length') ?? 0);
        if (len > MAX_SLIDE_BYTES) continue;
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.byteLength === 0 || buf.byteLength > MAX_SLIDE_BYTES) continue;
        const kind = detectImageKind(buf);
        if (!kind) continue;
        downloaded[i] = { kind, bytes: buf };
      } catch {
        // 单页加载失败跳过，保证其余页可导出
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(PDF_DOWNLOAD_CONCURRENCY, targetSlides.length) }, () => worker()),
  );

  const pdfDoc = await PDFDocument.create();
  let exportedPages = 0;
  let skippedPages = 0;

  for (const item of downloaded) {
    if (!item) {
      skippedPages += 1;
      continue;
    }
    try {
      const img =
        item.kind === 'png' ? await pdfDoc.embedPng(item.bytes) : await pdfDoc.embedJpg(item.bytes);
      const page = pdfDoc.addPage([img.width, img.height]);
      page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
      exportedPages += 1;
    } catch {
      skippedPages += 1;
    }
  }

  if (exportedPages === 0) {
    throw new Error('课件图片拉取失败或格式不受支持，暂无法生成 PDF');
  }

  const pdfBytes = await pdfDoc.save();
  return { pdfBytes, exportedPages, skippedPages };
}
