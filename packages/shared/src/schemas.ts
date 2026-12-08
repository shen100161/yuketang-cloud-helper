import { z } from 'zod';
import { YKT_DOMAIN_HOSTS } from './domains.js';

export const YktDomainSchema = z.enum(YKT_DOMAIN_HOSTS);

/**
 * 答题模式：
 * - OFF: 关闭
 * - SEMI_AUTO: 半自动（发题后 AI 推理并推送卡片，由用户点击提交或改选）
 * - SEMI_AUTO_FALLBACK: 半自动 + 超时自动兜底（截止前 10~15 秒用户未操作时自动提交 AI 答案）
 * - FULL_AUTO: 全自动（AI 推理后立即或在临近截止前自动提交）
 */
export const AnswerModeSchema = z.enum([
  'OFF',
  'SEMI_AUTO',
  'SEMI_AUTO_FALLBACK',
  'FULL_AUTO',
]);
export type AnswerMode = z.infer<typeof AnswerModeSchema>;

export const AiProviderSchema = z.enum([
  'DEEPSEEK',
  'QWEN',
  'GEMINI',
  'OPENAI_COMPAT',
]);
export type AiProvider = z.infer<typeof AiProviderSchema>;

export const EventKindSchema = z.enum([
  'SYSTEM',
  'SIGN_IN',
  'DYNAMIC_QR',
  'QUESTION',
  'CALL',
  'ANSWER',
  'LESSON_END',
  'HOMEWORK',
  'ERROR',
]);
export type EventKind = z.infer<typeof EventKindSchema>;

export const CourseRuleSchema = z.object({
  single: AnswerModeSchema.default('SEMI_AUTO_FALLBACK'),
  multiple: AnswerModeSchema.default('SEMI_AUTO_FALLBACK'),
  vote: AnswerModeSchema.default('SEMI_AUTO'),
  fillBlank: AnswerModeSchema.default('SEMI_AUTO'),
  shortAnswer: AnswerModeSchema.default('SEMI_AUTO'),
  nearDeadline: z.boolean().default(true),
  nearDeadlineMinSec: z.number().int().min(8).max(30).default(10),
  nearDeadlineMaxSec: z.number().int().min(10).max(45).default(15),
  allowRandomOrBlankOnAiFailure: z.boolean().default(false),
  contextSlidesCount: z.number().int().min(0).max(5).default(3),
  minConfidenceForAuto: z.number().min(0).max(1).default(0.6),
});
export type CourseRule = z.infer<typeof CourseRuleSchema>;

export const DEFAULT_COURSE_RULE: CourseRule = CourseRuleSchema.parse({});

export const NotificationPrefsSchema = z.object({
  webPush: z.boolean().default(true),
  androidNative: z.boolean().default(true),
  voiceTts: z.boolean().default(false),
  bark: z.boolean().default(false),
  pushPlus: z.boolean().default(false),
  email: z.boolean().default(false),
  webhook: z.boolean().default(false),
  events: z
    .array(EventKindSchema)
    .default(['QUESTION', 'CALL', 'DYNAMIC_QR', 'HOMEWORK', 'ANSWER', 'ERROR']),
});
export type NotificationPrefs = z.infer<typeof NotificationPrefsSchema>;

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = NotificationPrefsSchema.parse({});

export const PushChannelsConfigSchema = z.object({
  barkUrl: z.string().trim().max(500).optional().default(''),
  pushPlusToken: z.string().trim().max(200).optional().default(''),
  emailTo: z.string().trim().email().or(z.literal('')).optional().default(''),
  webhookUrl: z.string().trim().max(500).optional().default(''),
});
export type PushChannelsConfig = z.infer<typeof PushChannelsConfigSchema>;

export const AiKeyCreateSchema = z.object({
  name: z.string().trim().min(1).max(60),
  provider: AiProviderSchema,
  apiKey: z.string().trim().min(4).max(512),
  baseUrl: z.string().trim().max(300).optional().default(''),
  model: z.string().trim().min(1).max(120),
  priority: z.number().int().min(0).max(999).optional().default(0),
  enabled: z.boolean().optional().default(true),
});
export type AiKeyCreateInput = z.infer<typeof AiKeyCreateSchema>;

export const AiKeyUpdateSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  provider: AiProviderSchema.optional(),
  apiKey: z.string().trim().min(4).max(512).optional(),
  baseUrl: z.string().trim().max(300).optional(),
  model: z.string().trim().min(1).max(120).optional(),
  priority: z.number().int().min(0).max(999).optional(),
  enabled: z.boolean().optional(),
});

export const RegisterSchema = z.object({
  email: z.string().trim().email().max(120),
  password: z.string().min(8).max(100),
  inviteCode: z.string().trim().max(64).optional().default(''),
});

export const LoginSchema = z.object({
  email: z.string().trim().email().max(120),
  password: z.string().min(1).max(100),
});

export const RedeemCodeTypeSchema = z.enum(['DURATION', 'SLOT', 'BUNDLE']);
export type RedeemCodeType = z.infer<typeof RedeemCodeTypeSchema>;

export const GenerateRedeemCodesSchema = z.object({
  type: RedeemCodeTypeSchema,
  count: z.number().int().min(1).max(200),
  days: z.number().int().min(0).max(3650).default(0),
  extraSlots: z.number().int().min(0).max(20).default(0),
  batchNote: z.string().trim().max(120).optional().default(''),
  expiresInDays: z.number().int().min(1).max(3650).optional(),
});

export const RedeemSubmitSchema = z.object({
  code: z.string().trim().min(6).max(64),
});

export const ManualAnswerSubmitSchema = z.object({
  choices: z.array(z.string().trim().min(1).max(20)).optional(),
  text: z.string().max(4000).optional(),
  blanks: z.array(z.string().max(500)).optional(),
});
export type ManualAnswerSubmitInput = z.infer<typeof ManualAnswerSubmitSchema>;

export const AI_PROVIDER_DEFAULTS: Record<
  AiProvider,
  { label: string; defaultBaseUrl: string; defaultModel: string }
> = {
  DEEPSEEK: {
    label: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-flash',
  },
  QWEN: {
    label: '通义千问 · ModelScope',
    defaultBaseUrl: 'https://api-inference.modelscope.cn/v1',
    defaultModel: 'Qwen/Qwen2.5-VL-72B-Instruct',
  },
  GEMINI: {
    label: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
  },
  OPENAI_COMPAT: {
    label: 'OpenAI 兼容多模态接口',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
  },
};
