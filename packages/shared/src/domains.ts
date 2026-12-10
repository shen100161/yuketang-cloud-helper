export interface YktDomainInfo {
  host: YktDomainHost;
  label: string;
}

export const YKT_DOMAIN_HOSTS = [
  'www.yuketang.cn',
  'pro.yuketang.cn',
  'changjiang.yuketang.cn',
  'huanghe.yuketang.cn',
] as const;

export type YktDomainHost = (typeof YKT_DOMAIN_HOSTS)[number];

export const YKT_DOMAINS: readonly YktDomainInfo[] = [
  { host: 'www.yuketang.cn', label: '雨课堂（主站）' },
  { host: 'pro.yuketang.cn', label: '荷塘雨课堂' },
  { host: 'changjiang.yuketang.cn', label: '长江雨课堂' },
  { host: 'huanghe.yuketang.cn', label: '黄河雨课堂' },
] as const;

export function isSupportedYktDomain(host: string): host is YktDomainHost {
  return (YKT_DOMAIN_HOSTS as readonly string[]).includes(host);
}

export function assertYktDomain(host: string): YktDomainHost {
  if (!isSupportedYktDomain(host)) {
    throw new Error(`不支持的雨课堂站点：${host}`);
  }
  return host;
}

export function getYktDomainLabel(host: string): string {
  return YKT_DOMAINS.find((d) => d.host === host)?.label ?? host;
}

export interface ParsedDynamicQrUrl {
  domain: YktDomainHost;
  pathAndQuery: string;
  canonicalUrl: string;
  timestampMs: number | null;
}

/**
 * 严格校验雨课堂现场动态二维码链接：
 * 仅放行四大官方域名 + `/api/v3/lesson/check-in/dynamic-qr-code` 路径，防止向非官方地址泄露会话凭据。
 */
export function parseDynamicQrCheckInUrl(
  rawInput: string,
): { ok: true; value: ParsedDynamicQrUrl } | { ok: false; error: string } {
  const trimmed = rawInput.trim();
  if (!trimmed) return { ok: false, error: '二维码内容为空' };
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: '无法解析二维码链接，请对准雨课堂大屏动态二维码重试' };
  }
  if (url.protocol !== 'https:') {
    return { ok: false, error: '仅支持官方 HTTPS 雨课堂动态签到链接' };
  }
  const host = url.hostname.toLowerCase();
  if (!isSupportedYktDomain(host)) {
    return { ok: false, error: `不是受支持的雨课堂官方域名（${host}）` };
  }
  if (url.pathname !== '/api/v3/lesson/check-in/dynamic-qr-code') {
    return { ok: false, error: '该二维码不是雨课堂动态签到二维码（路径不匹配）' };
  }
  const c = url.searchParams.get('c')?.trim() || '';
  const t = url.searchParams.get('t')?.trim() || '';
  const s = url.searchParams.get('s')?.trim() || '';
  if (!c || !t || !s) {
    return { ok: false, error: '动态签到二维码缺少必要校验参数（c/t/s）' };
  }
  const parsedTs = Number(t);
  const timestampMs = Number.isFinite(parsedTs) && parsedTs > 1_000_000_000_000 ? parsedTs : null;
  const pathAndQuery = `${url.pathname}${url.search}`;
  return {
    ok: true,
    value: {
      domain: host,
      pathAndQuery,
      canonicalUrl: `https://${host}${pathAndQuery}`,
      timestampMs,
    },
  };
}
