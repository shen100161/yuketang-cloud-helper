import type { YktDomainHost } from '@ykt/shared';
import { sha256Hex } from '../security/crypto.js';
import type { YuketangGateway } from './client.js';
import { checkYktEnvelope } from './protocol.js';
import type { YktCourseItem, YktHomeworkItem } from './types.js';

const MAX_PAGES_PER_COURSE = 10; // 每门课最多检查最近 200 条动态

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function asStr(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return '';
}

function parseTimestamp(value: unknown): Date | null {
  if (typeof value === 'number' && value > 0) {
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === 'string' && value.trim()) {
    const num = Number(value);
    if (Number.isFinite(num) && num > 0) {
      return parseTimestamp(num);
    }
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return new Date(parsed);
  }
  return null;
}

function stripHtml(text: string): string {
  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeHomeworkContentHash(hw: {
  title: string;
  contentSummary: string;
  deadlineAt: Date | null;
}): string {
  return sha256Hex(
    JSON.stringify({
      title: hw.title.trim(),
      contentSummary: hw.contentSummary.trim(),
      deadlineAt: hw.deadlineAt ? hw.deadlineAt.toISOString() : '',
    }),
  );
}

export async function fetchCourseHomeworks(
  gateway: YuketangGateway,
  domain: YktDomainHost,
  sessionId: string,
  course: YktCourseItem,
): Promise<YktHomeworkItem[]> {
  const discovered = new Map<string, YktHomeworkItem>();

  for (let page = 0; page < MAX_PAGES_PER_COURSE; page += 1) {
    const path = `/v2/api/web/logs/learn/${encodeURIComponent(course.classroomId)}?actype=-1&page=${page}&offset=20&sort=-1`;
    const root = await gateway.fetchJsonRaw(domain, sessionId, path);
    const data = checkYktEnvelope(root);
    const activities = asArray(data.activities);

    for (const rawAct of activities) {
      const act = asObj(rawAct);
      const actType = Number(act.type);
      if (actType !== 4 && actType !== 19) continue;

      const hwType: 'QUIZ' | 'EXERCISE' = actType === 4 ? 'QUIZ' : 'EXERCISE';
      const hwId = asStr(act.courseware_id).trim() || asStr(act.id).trim();
      if (!hwId) continue;

      const leafId = asStr(act.courseware_id).trim() || asStr(act.leaf_id).trim();
      const title = asStr(act.title).trim() || (hwType === 'QUIZ' ? '普通作业' : '新版练习');
      const deadlineAt = parseTimestamp(act.deadline ?? act.end_time);
      const key = `${hwType}:${hwId}`;

      if (!discovered.has(key)) {
        discovered.set(key, {
          classroomId: course.classroomId,
          courseName: course.courseName,
          hwType,
          hwId,
          leafId,
          skuId: asStr(act.sku_id).trim(),
          title,
          contentSummary: '',
          deadlineAt,
          detailUrl: `https://${domain}/v2/web/studentLog/${encodeURIComponent(course.classroomId)}`,
        });
      }
    }

    if (activities.length < 20) break;
  }

  const enriched: YktHomeworkItem[] = [];
  for (const item of discovered.values()) {
    try {
      enriched.push(await enrichHomeworkDetail(gateway, domain, sessionId, item));
    } catch {
      enriched.push({
        ...item,
        contentSummary: item.contentSummary || '（暂无法读取完整详情，请前往雨课堂官方端查看）',
      });
    }
  }
  return enriched;
}

async function enrichHomeworkDetail(
  gateway: YuketangGateway,
  domain: YktDomainHost,
  sessionId: string,
  item: YktHomeworkItem,
): Promise<YktHomeworkItem> {
  if (item.hwType === 'QUIZ') {
    const root = await gateway.fetchJsonRaw(
      domain,
      sessionId,
      `/v2/api/web/quiz/quiz_info?classroom_id=${encodeURIComponent(item.classroomId)}&quiz_id=${encodeURIComponent(item.hwId)}`,
    );
    const data = checkYktEnvelope(root);
    const quiz = asObj(data.quiz ?? data);
    const title = asStr(quiz.title).trim() || item.title;
    const deadlineAt = parseTimestamp(quiz.deadline ?? quiz.end_time) ?? item.deadlineAt;
    const count = Number(quiz.problem_count ?? quiz.count ?? 0);
    const summaryParts: string[] = [];
    if (count > 0) summaryParts.push(`共 ${count} 题`);
    const desc = stripHtml(asStr(quiz.description ?? quiz.intro));
    if (desc) summaryParts.push(desc.slice(0, 600));
    return {
      ...item,
      title,
      deadlineAt,
      contentSummary: summaryParts.join('；') || '普通作业（详情请前往官方端查看）',
    };
  }

  // 新版练习（type=19）
  if (!item.leafId) return item;
  const leafRoot = await gateway.fetchJsonRaw(
    domain,
    sessionId,
    `/mooc-api/v1/lms/learn/leaf_info/${encodeURIComponent(item.classroomId)}/${encodeURIComponent(item.leafId)}/`,
  );
  const leafData = checkYktEnvelope(leafRoot);
  const contentInfo = asObj(leafData.content_info);
  const exerciseId = asStr(contentInfo.leaf_type_id).trim();
  const skuId = asStr(leafData.sku_id).trim() || item.skuId;
  const deadlineAt = parseTimestamp(contentInfo.score_deadline ?? leafData.deadline) ?? item.deadlineAt;
  const title = asStr(leafData.name).trim() || item.title;

  if (!exerciseId || !skuId) {
    return {
      ...item,
      title,
      deadlineAt,
      contentSummary: '新版练习（完整题目与附件请前往官方端查看）',
    };
  }

  const exRoot = await gateway.fetchJsonRaw(
    domain,
    sessionId,
    `/mooc-api/v1/lms/exercise/get_exercise_list/${encodeURIComponent(exerciseId)}/${encodeURIComponent(skuId)}/`,
  );
  const exData = checkYktEnvelope(exRoot);
  const problems = asArray(exData.problems);
  const excerpts = problems
    .slice(0, 10)
    .map((p, idx) => {
      const content = asObj(asObj(p).content);
      const body = stripHtml(asStr(content.Body ?? content.body));
      return body ? `${idx + 1}. ${body.slice(0, 120)}` : '';
    })
    .filter(Boolean);

  const extraNote = problems.length > 30 ? '（题目超过 30 题，完整内容请前往官方端查看）' : '';
  const summary =
    excerpts.length > 0
      ? `共 ${problems.length} 题：${excerpts.join(' | ')}${extraNote}`.slice(0, 1200)
      : `共 ${problems.length} 题（请前往官方端查看）`;

  return {
    ...item,
    title,
    skuId,
    deadlineAt,
    contentSummary: summary,
  };
}
