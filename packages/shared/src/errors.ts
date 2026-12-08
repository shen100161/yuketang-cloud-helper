export type LessonEntryIssueCode =
  | 'REJECTED'
  | 'ACCESS'
  | 'MEMBERSHIP'
  | 'IDENTITY'
  | 'RESTRICTED'
  | 'FINISHED'
  | 'DYNAMIC_QR'
  | 'RATE_LIMIT';

export interface LessonEntryIssueMeta {
  issue: LessonEntryIssueCode;
  summary: string;
  advice: string;
}

export const LESSON_ENTRY_ISSUES: Record<LessonEntryIssueCode, LessonEntryIssueMeta> = {
  REJECTED: {
    issue: 'REJECTED',
    summary: '入课请求被拒绝，具体原因待确认',
    advice: '请检查账号登录状态并在官方雨课堂核对',
  },
  ACCESS: {
    issue: 'ACCESS',
    summary: '当前账号无权进入该课堂',
    advice: '请确认雨课堂站点和账号是否正确',
  },
  MEMBERSHIP: {
    issue: 'MEMBERSHIP',
    summary: '当前账号尚未加入该班级',
    advice: '请在官方雨课堂加入班级后重试',
  },
  IDENTITY: {
    issue: 'IDENTITY',
    summary: '当前账号需要绑定学校身份',
    advice: '请在官方雨课堂完成身份绑定后重试',
  },
  RESTRICTED: {
    issue: 'RESTRICTED',
    summary: '班级限制加入或人数已满',
    advice: '请在官方雨课堂确认加入条件',
  },
  FINISHED: {
    issue: 'FINISHED',
    summary: '服务端提示课堂已结束',
    advice: '请在官方雨课堂核对当前课堂状态',
  },
  DYNAMIC_QR: {
    issue: 'DYNAMIC_QR',
    summary: '该课堂开启了动态二维码签到',
    advice: '请立即打开官方雨课堂扫描现场有效二维码完成考勤',
  },
  RATE_LIMIT: {
    issue: 'RATE_LIMIT',
    summary: '入课请求过于频繁',
    advice: '系统正在降低请求频率并稍后重试',
  },
};

export function classifyLessonEntryCode(code?: number | null): LessonEntryIssueMeta {
  switch (code) {
    case 50000:
    case 50002:
    case 50003:
      return LESSON_ENTRY_ISSUES.ACCESS;
    case 50027:
      return LESSON_ENTRY_ISSUES.MEMBERSHIP;
    case 50015:
    case 50019:
      return LESSON_ENTRY_ISSUES.IDENTITY;
    case 50017:
    case 50018:
    case 50020:
    case 50021:
    case 50022:
      return LESSON_ENTRY_ISSUES.RESTRICTED;
    case 50004:
      return LESSON_ENTRY_ISSUES.FINISHED;
    case 50070:
      return LESSON_ENTRY_ISSUES.DYNAMIC_QR;
    case 50025:
    case 50029:
      return LESSON_ENTRY_ISSUES.RATE_LIMIT;
    default:
      return LESSON_ENTRY_ISSUES.REJECTED;
  }
}

export type ValidationDetailCode =
  | 'STRING_TYPE'
  | 'NUMBER_TYPE'
  | 'JSON'
  | 'REQUIRED'
  | 'PARAMETERS'
  | 'CSRF';

export const VALIDATION_DETAIL_LABELS: Record<ValidationDetailCode, string> = {
  STRING_TYPE: '服务端要求字符串字段',
  NUMBER_TYPE: '服务端要求数字字段',
  JSON: '服务端无法解析请求 JSON',
  REQUIRED: '服务端提示缺少必填参数',
  PARAMETERS: '服务端提示请求参数校验失败',
  CSRF: '服务端要求请求校验信息',
};

export function classifyValidationMessage(message: string): ValidationDetailCode | null {
  const text = message.slice(0, 1024);
  if (/\b(?:csrf|xsrf)\b/i.test(text)) return 'CSRF';
  if (/cannot unmarshal number[^\r\n]*of type string|expected (?:a )?string|must be (?:a )?string/i.test(text)) {
    return 'STRING_TYPE';
  }
  if (/cannot unmarshal string[^\r\n]*of type (?:u?int(?:\d+)?|float(?:\d+)?|number)|expected (?:an? )?(?:integer|number)|must be (?:an? )?(?:integer|number)/i.test(text)) {
    return 'NUMBER_TYPE';
  }
  if (/invalid.*json|json.*(?:decode|syntax|parse)|invalid character|无法解析.*json/i.test(text)) {
    return 'JSON';
  }
  if (/missing.*required|required.*field|不能为空|缺少.*参数/i.test(text)) {
    return 'REQUIRED';
  }
  if (/validation.*failed|invalid (?:request|param)|参数.*(?:错误|不合法|校验失败)|bad request/i.test(text)) {
    return 'PARAMETERS';
  }
  return null;
}
