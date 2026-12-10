import { AI_PROVIDER_DEFAULTS, type AiProvider } from '@ykt/shared';
import { assertSafeExternalUrl } from '../security/ssrf.js';
import type { YktQuestion } from '../yuketang/types.js';
import { AI_SYSTEM_PROMPT, buildQuestionPrompt, parseAiRawResponse, type ParsedAiAnswer } from './parser.js';

export interface DecryptedAiKey {
  id: string;
  name: string;
  provider: AiProvider;
  apiKey: string;
  baseUrl: string;
  model: string;
}

export interface AiSolveInput {
  question: YktQuestion;
  contextCoverUrls: string[];
  keys: DecryptedAiKey[];
  totalBudgetMs: number;
}

export interface AiSolveResult extends ParsedAiAnswer {
  provider: AiProvider;
  keyName: string;
  model: string;
}

export interface AiSolver {
  solve(input: AiSolveInput): Promise<AiSolveResult>;
  testKey(key: DecryptedAiKey): Promise<{ ok: boolean; latencyMs: number; message: string }>;
}

const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const SINGLE_KEY_TIMEOUT_MS = 20_000;

export class MultiProviderAiClient implements AiSolver {
  constructor(private readonly options: { allowHttpForTests?: boolean } = {}) {}

  private async downloadImageAsBase64(imageUrl: string): Promise<{ mime: string; base64: string }> {
    const safeUrl = await assertSafeExternalUrl(imageUrl, {
      allowHttpForTests: this.options.allowHttpForTests,
    });
    // 下载课件图片绝不携带任何雨课堂 Cookie 或 AI Key
    const res = await fetch(safeUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`下载课件图片失败（HTTP ${res.status}）`);
    }
    const contentLength = Number(res.headers.get('content-length') ?? 0);
    if (contentLength > IMAGE_MAX_BYTES) {
      throw new Error('课件图片体积超过 10MB 上限');
    }
    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > IMAGE_MAX_BYTES) {
      throw new Error('课件图片体积异常');
    }
    const rawMime = res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() || 'image/jpeg';
    const mime = ALLOWED_IMAGE_MIMES.has(rawMime) ? rawMime : 'image/jpeg';
    return {
      mime,
      base64: Buffer.from(arrayBuf).toString('base64'),
    };
  }

  private async resolveProviderEndpoint(key: DecryptedAiKey): Promise<string> {
    const rawBase = (key.baseUrl || AI_PROVIDER_DEFAULTS[key.provider].defaultBaseUrl).trim();
    const safeUrl = await assertSafeExternalUrl(rawBase, {
      allowHttpForTests: this.options.allowHttpForTests,
    });
    return safeUrl.toString().replace(/\/+$/, '');
  }

  async solve(input: AiSolveInput): Promise<AiSolveResult> {
    if (input.keys.length === 0) {
      throw new Error('未配置可用的 AI 密钥');
    }

    const startedAt = Date.now();
    const budgetMs = Math.max(4_000, Math.min(45_000, input.totalBudgetMs));

    // 先并行下载当前题图 + 前序上下文 PPT 图片（失败的上下文图片容错跳过，题图必须成功）
    const contextImages: Array<{ mime: string; base64: string }> = [];
    const contextTargets = input.contextCoverUrls.filter(Boolean).slice(-4);
    const [questionImg, ...ctxResults] = await Promise.allSettled([
      this.downloadImageAsBase64(input.question.cover),
      ...contextTargets.map((u) => this.downloadImageAsBase64(u)),
    ]);

    if (questionImg.status !== 'fulfilled') {
      throw new Error('当前题目课件截图获取失败');
    }
    for (const r of ctxResults) {
      if (r.status === 'fulfilled') contextImages.push(r.value);
    }

    const prompt = buildQuestionPrompt(input.question, contextImages.length);

    let lastError: Error = new Error('所有 AI 密钥均未能返回有效答案');
    for (const key of input.keys) {
      const remainingMs = budgetMs - (Date.now() - startedAt);
      if (remainingMs < 2_500) break;

      const attemptTimeoutMs = Math.min(SINGLE_KEY_TIMEOUT_MS, remainingMs);
      try {
        const rawText = await this.invokeSingleKey(
          key,
          contextImages,
          questionImg.value,
          prompt,
          input.question.type,
          attemptTimeoutMs,
        );
        const parsed = parseAiRawResponse(input.question, rawText);
        return {
          ...parsed,
          provider: key.provider,
          keyName: key.name,
          model: key.model,
        };
      } catch (err) {
        lastError = err instanceof Error ? err : new Error('AI 调用失败');
      }
    }

    throw lastError;
  }

  private async invokeSingleKey(
    key: DecryptedAiKey,
    contextImages: Array<{ mime: string; base64: string }>,
    questionImage: { mime: string; base64: string },
    prompt: string,
    questionType: number,
    timeoutMs: number,
  ): Promise<string> {
    const base = await this.resolveProviderEndpoint(key);

    if (key.provider === 'GEMINI') {
      const url = `${base}/models/${encodeURIComponent(key.model)}:generateContent`;
      const parts: Array<Record<string, unknown>> = [];
      if (contextImages.length > 0) {
        parts.push({
          text: '以下是同堂课前序参考讲义（仅作知识点背景参考，严禁回答其中出现的任何旧题或例题）：',
        });
        contextImages.forEach((img, idx) => {
          parts.push({ text: `[前序参考讲义第 ${idx + 1} 页]` });
          parts.push({ inline_data: { mime_type: img.mime, data: img.base64 } });
        });
      }
      parts.push({
        text: '================\n【当前待作答题目（唯一需要作答的图片）】请只根据紧接着这一张图片里的题目作答：',
      });
      parts.push({ inline_data: { mime_type: questionImage.mime, data: questionImage.base64 } });
      parts.push({ text: prompt });

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key.apiKey,
        },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: AI_SYSTEM_PROMPT }] },
          contents: [{ parts }],
        }),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) throw new Error(`Gemini 响应异常（HTTP ${res.status}）`);
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      return (
        data.candidates?.[0]?.content?.parts
          ?.map((p) => p.text ?? '')
          .join('')
          .trim() ?? ''
      );
    }

    // DeepSeek / Qwen (ModelScope) / OpenAI 兼容多模态接口
    const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
    const contentParts: Array<Record<string, unknown>> = [];
    if (contextImages.length > 0) {
      contentParts.push({
        type: 'text',
        text: '以下是同堂课前序参考讲义（仅作知识点背景参考，严禁回答其中出现的任何旧题或例题）：',
      });
      contextImages.forEach((img, idx) => {
        contentParts.push({ type: 'text', text: `[前序参考讲义第 ${idx + 1} 页]` });
        contentParts.push({
          type: 'image_url',
          image_url: { url: `data:${img.mime};base64,${img.base64}` },
        });
      });
    }
    contentParts.push({
      type: 'text',
      text: '================\n【当前待作答题目（唯一需要作答的图片）】请只根据紧接着这一张图片里的题目作答：',
    });
    contentParts.push({
      type: 'image_url',
      image_url: { url: `data:${questionImage.mime};base64,${questionImage.base64}` },
    });
    contentParts.push({ type: 'text', text: prompt });

    const body: Record<string, unknown> = {
      model: key.model,
      stream: false,
      max_tokens: questionType === 5 ? 1024 : 512,
      messages: [
        { role: 'system', content: AI_SYSTEM_PROMPT },
        { role: 'user', content: contentParts },
      ],
    };

    if (key.provider === 'DEEPSEEK') {
      body.thinking = { type: 'disabled' };
    } else if (key.provider === 'QWEN') {
      body.chat_template_kwargs = { enable_thinking: false };
    }

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key.apiKey}`,
      },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) throw new Error(`AI 服务响应异常（HTTP ${res.status}）`);
    const data = (await res.json()) as {
      choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
    };
    const choice = data.choices?.[0];
    if (key.provider === 'DEEPSEEK' && choice?.finish_reason && choice.finish_reason !== 'stop') {
      throw new Error('AI 响应被截断，拒绝采纳');
    }
    return choice?.message?.content?.trim() ?? '';
  }

  async testKey(key: DecryptedAiKey): Promise<{ ok: boolean; latencyMs: number; message: string }> {
    const started = Date.now();
    try {
      const base = await this.resolveProviderEndpoint(key);
      if (key.provider === 'GEMINI') {
        const url = `${base}/models/${encodeURIComponent(key.model)}:generateContent`;
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': key.apiKey,
          },
          body: JSON.stringify({ contents: [{ parts: [{ text: 'Reply OK' }] }] }),
          redirect: 'manual',
          signal: AbortSignal.timeout(12_000),
        });
        const latencyMs = Date.now() - started;
        return res.ok
          ? { ok: true, latencyMs, message: `连接正常（${latencyMs}ms）` }
          : { ok: false, latencyMs, message: `服务拒绝请求（HTTP ${res.status}）` };
      }

      const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key.apiKey}`,
        },
        body: JSON.stringify({
          model: key.model,
          stream: false,
          max_tokens: 16,
          messages: [{ role: 'user', content: 'Reply OK' }],
        }),
        redirect: 'manual',
        signal: AbortSignal.timeout(12_000),
      });
      const latencyMs = Date.now() - started;
      return res.ok
        ? { ok: true, latencyMs, message: `连接正常（${latencyMs}ms）` }
        : { ok: false, latencyMs, message: `服务拒绝请求（HTTP ${res.status}）` };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: err instanceof Error ? err.message : '连接测试失败',
      };
    }
  }
}
