import type { AnswerPayload, YktQuestion } from '../yuketang/types.js';

export interface ParsedAiAnswer {
  payload: AnswerPayload;
  confidence: number;
  reasoning: string;
}

export function buildQuestionPrompt(question: YktQuestion, contextSlidesCount: number): string {
  const ctxNote =
    contextSlidesCount > 0
      ? `前面附带的 ${contextSlidesCount} 张图片是本堂课前序 PPT 内容，最后一张图片是当前题目页。请结合前序课件知识点准确作答。`
      : '附带的图片是当前课堂题目页，请仔细阅读题干和选项后作答。';

  if (question.type === 5) {
    return [
      ctxNote,
      '这是一道主观简答题。请严格返回 JSON 对象，不要包含 Markdown 代码块之外的多余文字：',
      '{"answer":"简明准确的答案文本","confidence":0.85,"reasoning":"一句话依据"}',
    ].join('\n');
  }

  if (question.type === 4) {
    const count = Math.max(1, question.blanksCount);
    return [
      ctxNote,
      `这是一道填空题，共有 ${count} 个空位。请严格返回 JSON 对象：`,
      '{"blanks":["第1空答案","第2空答案"],"confidence":0.85,"reasoning":"一句话依据"}',
      `blanks 数组长度必须严格等于 ${count}。`,
    ].join('\n');
  }

  const optionsList = question.options.length > 0 ? question.options.join(', ') : 'A, B, C, D';
  const countDesc =
    question.type === 1
      ? '恰好 1 个正确选项'
      : question.type === 3
        ? `最多 ${question.maxChoices} 个合理选项`
        : '所有正确选项';

  return [
    ctxNote,
    `请从候选选项 [${optionsList}] 中选择${countDesc}。`,
    '请严格返回 JSON 对象，不要输出其他无关解释：',
    '{"choices":["A"],"confidence":0.9,"reasoning":"一句话解题依据"}',
  ].join('\n');
}

function tryParseJsonBlock(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

function clampConfidence(value: unknown, fallback = 0.75): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

export function parseAiRawResponse(question: YktQuestion, rawText: string): ParsedAiAnswer {
  const cleaned = rawText.trim();
  if (!cleaned) {
    throw new Error('AI 未返回任何文本内容');
  }

  const jsonObj = tryParseJsonBlock(cleaned);
  const reasoning =
    jsonObj && typeof jsonObj.reasoning === 'string'
      ? jsonObj.reasoning.trim().slice(0, 300)
      : '';
  const confidence = jsonObj ? clampConfidence(jsonObj.confidence, 0.8) : 0.7;

  // 主观简答题
  if (question.type === 5) {
    const answerText =
      jsonObj && typeof jsonObj.answer === 'string' ? jsonObj.answer.trim() : cleaned;
    if (!answerText || answerText.length > 4000) {
      throw new Error('AI 简答题答案为空或超长');
    }
    return {
      payload: { kind: 'text', text: answerText },
      confidence,
      reasoning,
    };
  }

  // 填空题
  if (question.type === 4) {
    const expectedCount = Math.max(1, question.blanksCount);
    let blanks: string[] = [];
    if (jsonObj && Array.isArray(jsonObj.blanks)) {
      blanks = jsonObj.blanks.map((v) => String(v ?? '').trim()).filter(Boolean);
    } else if (jsonObj && typeof jsonObj.answer === 'string') {
      blanks = jsonObj.answer
        .split(/[\n；;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    if (blanks.length !== expectedCount) {
      throw new Error(`AI 填空题空位数量不匹配（预期 ${expectedCount}，实际 ${blanks.length}）`);
    }
    return {
      payload: { kind: 'blanks', blanks },
      confidence,
      reasoning,
    };
  }

  // 单选 / 多选 / 投票
  const optionMap = new Map<string, string>();
  for (const opt of question.options) {
    optionMap.set(opt.toUpperCase(), opt);
  }

  let rawTokens: string[] = [];
  if (jsonObj && Array.isArray(jsonObj.choices)) {
    rawTokens = jsonObj.choices.map((x) => String(x ?? '').trim().toUpperCase()).filter(Boolean);
  } else if (jsonObj && typeof jsonObj.answer === 'string') {
    rawTokens = jsonObj.answer
      .toUpperCase()
      .split(/[,，、\s]+/)
      .filter(Boolean);
  } else {
    rawTokens = cleaned
      .toUpperCase()
      .split(/[,，、\s]+/)
      .filter(Boolean);
  }

  // 支持 "AB" 紧凑格式拆分为 ["A", "B"]
  if (rawTokens.length === 1 && rawTokens[0] && rawTokens[0].length > 1 && !optionMap.has(rawTokens[0])) {
    const chars = rawTokens[0].split('');
    if (chars.every((c) => optionMap.has(c))) {
      rawTokens = chars;
    }
  }

  const picked: string[] = [];
  for (const token of rawTokens) {
    const canonical = optionMap.get(token);
    if (!canonical) {
      throw new Error(`AI 返回了不在候选列表中的选项：${token}`);
    }
    if (!picked.includes(canonical)) {
      picked.push(canonical);
    }
  }

  if (picked.length === 0) {
    throw new Error('AI 未返回有效选项');
  }
  if (question.type === 1 && picked.length > 1) {
    throw new Error('单选题 AI 返回了多个选项');
  }

  return {
    payload: { kind: 'choices', choices: picked.slice(0, question.maxChoices) },
    confidence,
    reasoning,
  };
}
