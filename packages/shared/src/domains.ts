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
