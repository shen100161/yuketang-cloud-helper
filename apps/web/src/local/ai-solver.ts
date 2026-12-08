import { AI_PROVIDER_DEFAULTS, type AiProvider } from '@ykt/shared';
import { nativeHttp } from './native-bridge';
import type { LocalAiKey } from './store';
import type { LocalAnswerPayload, LocalQuestion } from './ykt-protocol';

export interface LocalAiSolveResult {
  payload: LocalAnswerPayload;
  confidence: number;
  reasoning: string;
  provider: AiProvider;
  model: string;
}

function buildPrompt(question: LocalQuestion, contextCount: number): string {
  const ctx =
    contextCount > 0
      ? `前面附带的 ${contextCount} 张图片是本堂课前序 PPT 内容，最后一张图片是当前题目页。请结合前序课件准确作答。`
      : '附带图片是当前课堂题目页，请仔细阅读题干和选项后作答。';

  if (question.type === 5) {
    return `${ctx}\n这是一道主观简答题。请严格返回 JSON 对象：\n{"answer":"简明准确的答案","confidence":0.85,"reasoning":"一句话依据"}`;
  }
  if (question.type === 4) {
    const c = Math.max(1, question.blanksCount);
    return `${ctx}\n这是一道填空题，共有 ${c} 个空位。请严格返回 JSON 对象：\n{"blanks":["第1空"],"confidence":0.85,"reasoning":"一句话依据"}\nblanks 数组长度必须等于 ${c}。`;
  }
  const opts = question.options.length ? question.options.join(', ') : 'A, B, C, D';
  const desc =
    question.type === 1 ? '恰好 1 个正确选项' : question.type === 3 ? `最多 ${question.maxChoices} 个合理选项` : '所有正确选项';
  return `${ctx}\n请从 [${opts}] 中选择${desc}。请严格返回 JSON 对象：\n{"choices":["A"],"confidence":0.9,"reasoning":"一句话依据"}`;
}

function tryJson(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    const obj = JSON.parse(candidate);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? (obj as Record<string, unknown>) : null;
  } catch {
    const s = candidate.indexOf('{');
    const e = candidate.lastIndexOf('}');
    if (s >= 0 && e > s) {
      try {
        const obj = JSON.parse(candidate.slice(s, e + 1));
        return obj && typeof obj === 'object' && !Array.isArray(obj) ? (obj as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function parseRawAnswer(question: LocalQuestion, raw: string): Omit<LocalAiSolveResult, 'provider' | 'model'> {
  const cleaned = raw.trim();
  if (!cleaned) throw new Error('AI 未返回内容');
  const obj = tryJson(cleaned);
  const reasoning = typeof obj?.reasoning === 'string' ? obj.reasoning.trim().slice(0, 260) : '';
  const confRaw = Number(obj?.confidence);
  const confidence = Number.isFinite(confRaw) ? Math.max(0, Math.min(1, confRaw)) : 0.78;

  if (question.type === 5) {
    const text = typeof obj?.answer === 'string' ? obj.answer.trim() : cleaned;
    if (!text) throw new Error('AI 简答题答案为空');
    return { payload: { kind: 'text', text: text.slice(0, 4000) }, confidence, reasoning };
  }

  if (question.type === 4) {
    const count = Math.max(1, question.blanksCount);
    const blanks = Array.isArray(obj?.blanks)
      ? obj.blanks.map((x) => String(x ?? '').trim()).filter(Boolean)
      : [];
    if (blanks.length !== count) throw new Error(`填空题空位数不匹配（预期 ${count}）`);
    return { payload: { kind: 'blanks', blanks }, confidence, reasoning };
  }

  const optMap = new Map(question.options.map((o) => [o.toUpperCase(), o]));
  let tokens: string[] = Array.isArray(obj?.choices)
    ? obj.choices.map((x) => String(x ?? '').trim().toUpperCase()).filter(Boolean)
    : (typeof obj?.answer === 'string' ? obj.answer : cleaned)
        .toUpperCase()
        .split(/[,，、\s]+/)
        .filter(Boolean);

  if (tokens.length === 1 && tokens[0]!.length > 1 && !optMap.has(tokens[0]!)) {
    const chars = tokens[0]!.split('');
    if (chars.every((c) => optMap.has(c))) tokens = chars;
  }

  const picked: string[] = [];
  for (const t of tokens) {
    const canonical = optMap.get(t);
    if (!canonical) throw new Error(`无效选项：${t}`);
    if (!picked.includes(canonical)) picked.push(canonical);
  }
  if (!picked.length) throw new Error('AI 未返回有效选项');
  if (question.type === 1 && picked.length > 1) throw new Error('单选题返回了多个选项');
  return { payload: { kind: 'choices', choices: picked.slice(0, question.maxChoices) }, confidence, reasoning };
}

async function downloadImageBase64(url: string): Promise<{ mime: string; base64: string }> {
  const res = await nativeHttp({
    url,
    method: 'GET',
    returnBase64: true,
    followRedirects: true,
  });
  if (!res.ok || !res.base64) throw new Error('下载课件截图失败');
  return { mime: res.mimeType || 'image/jpeg', base64: res.base64 };
}

async function invokeKey(
  key: LocalAiKey,
  images: Array<{ mime: string; base64: string }>,
  prompt: string,
  questionType: number,
): Promise<string> {
  const base = (key.baseUrl || AI_PROVIDER_DEFAULTS[key.provider].defaultBaseUrl).trim().replace(/\/+$/, '');

  if (key.provider === 'GEMINI') {
    const url = `${base}/models/${encodeURIComponent(key.model)}:generateContent`;
    const parts: Array<Record<string, unknown>> = images.map((img) => ({
      inline_data: { mime_type: img.mime, data: img.base64 },
    }));
    parts.push({ text: prompt });
    const res = await nativeHttp({
      url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key.apiKey },
      body: JSON.stringify({ contents: [{ parts }] }),
    });
    if (!res.ok) throw new Error(`Gemini 异常（HTTP ${res.status}）`);
    const data = JSON.parse(res.body || '{}') as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('').trim() ?? '';
  }

  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  const content: Array<Record<string, unknown>> = images.map((img) => ({
    type: 'image_url',
    image_url: { url: `data:${img.mime};base64,${img.base64}` },
  }));
  content.push({ type: 'text', text: prompt });

  const body: Record<string, unknown> = {
    model: key.model,
    stream: false,
    max_tokens: questionType === 5 ? 1024 : 256,
    messages: [{ role: 'user', content }],
  };
  if (key.provider === 'DEEPSEEK') body.thinking = { type: 'disabled' };
  else if (key.provider === 'QWEN') body.chat_template_kwargs = { enable_thinking: false };

  const res = await nativeHttp({
    url,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key.apiKey}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`AI 服务异常（HTTP ${res.status}）`);
  const data = JSON.parse(res.body || '{}') as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return data.choices?.[0]?.message?.content?.trim() ?? '';
}

export async function localSolveQuestionWithAi(
  question: LocalQuestion,
  contextCoverUrls: string[],
  keys: LocalAiKey[],
): Promise<LocalAiSolveResult> {
  const usable = keys.filter((k) => k.enabled && k.apiKey.trim());
  if (!usable.length) throw new Error('未配置可用的 AI 密钥');

  const [mainImg, ...ctxRes] = await Promise.allSettled([
    downloadImageBase64(question.cover),
    ...contextCoverUrls.slice(-4).map((u) => downloadImageBase64(u)),
  ]);
  if (mainImg.status !== 'fulfilled') throw new Error('题目课件图片下载失败');

  const ctxImgs = ctxRes
    .filter((r): r is PromiseFulfilledResult<{ mime: string; base64: string }> => r.status === 'fulfilled')
    .map((r) => r.value);
  const allImgs = [...ctxImgs, mainImg.value];
  const prompt = buildPrompt(question, ctxImgs.length);

  let lastErr: Error = new Error('所有 AI 密钥均未能作答');
  for (const key of usable) {
    try {
      const raw = await invokeKey(key, allImgs, prompt, question.type);
      const parsed = parseRawAnswer(question, raw);
      return { ...parsed, provider: key.provider, model: key.model };
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error('AI 调用失败');
    }
  }
  throw lastErr;
}

export async function localTestAiKey(
  key: LocalAiKey,
): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const start = Date.now();
  try {
    const base = (key.baseUrl || AI_PROVIDER_DEFAULTS[key.provider].defaultBaseUrl).trim().replace(/\/+$/, '');
    if (key.provider === 'GEMINI') {
      const res = await nativeHttp({
        url: `${base}/models/${encodeURIComponent(key.model)}:generateContent`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key.apiKey },
        body: JSON.stringify({ contents: [{ parts: [{ text: 'Reply OK' }] }] }),
      });
      const ms = Date.now() - start;
      return res.ok ? { ok: true, latencyMs: ms, message: `连接正常（${ms}ms）` } : { ok: false, latencyMs: ms, message: `HTTP ${res.status}` };
    }
    const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
    const res = await nativeHttp({
      url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key.apiKey}` },
      body: JSON.stringify({ model: key.model, stream: false, max_tokens: 16, messages: [{ role: 'user', content: 'Reply OK' }] }),
    });
    const ms = Date.now() - start;
    return res.ok ? { ok: true, latencyMs: ms, message: `连接正常（${ms}ms）` } : { ok: false, latencyMs: ms, message: `HTTP ${res.status}` };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: err instanceof Error ? err.message : '连接失败',
    };
  }
}
