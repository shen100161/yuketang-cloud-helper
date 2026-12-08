import { describe, expect, it } from 'vitest';
import { SecretBox, maskSecret } from '../src/security/crypto.js';
import { hashPassword, verifyPassword } from '../src/security/password.js';
import { assertSafeExternalUrl, isBlockedIp } from '../src/security/ssrf.js';

describe('Security primitives: crypto, password, SSRF', () => {
  it('encrypts and decrypts with AES-256-GCM and detects tampering', () => {
    const box = new SecretBox('test-master-key-with-sufficient-entropy-123456');
    const cipher1 = box.encrypt('sk-secret-api-key-999');
    const cipher2 = box.encrypt('sk-secret-api-key-999');

    expect(cipher1).not.toBe(cipher2); // 随机 IV
    expect(box.decrypt(cipher1)).toBe('sk-secret-api-key-999');
    expect(() => box.decrypt(`${cipher1}tampered`)).toThrow();
    expect(maskSecret('sk-secret-api-key-999')).toBe('sk-****-999');
  });

  it('hashes and verifies passwords with scrypt', async () => {
    const hash = await hashPassword('StrongPass!2026');
    expect(await verifyPassword('StrongPass!2026', hash)).toBe(true);
    expect(await verifyPassword('WrongPass!2026', hash)).toBe(false);
  });

  it('blocks private, loopback, metadata IPs and non-HTTPS URLs', async () => {
    expect(isBlockedIp('127.0.0.1')).toBe(true);
    expect(isBlockedIp('10.0.0.5')).toBe(true);
    expect(isBlockedIp('169.254.169.254')).toBe(true);
    expect(isBlockedIp('192.168.1.1')).toBe(true);
    expect(isBlockedIp('::1')).toBe(true);
    expect(isBlockedIp('8.8.8.8')).toBe(false);

    await expect(assertSafeExternalUrl('http://api.deepseek.com/v1')).rejects.toThrow(/HTTPS/);
    await expect(assertSafeExternalUrl('https://localhost:8787/test')).rejects.toThrow(/本地|内网/);
    await expect(assertSafeExternalUrl('https://169.254.169.254/latest/meta-data')).rejects.toThrow(/内网|保留/);
    await expect(assertSafeExternalUrl('https://user:pass@8.8.8.8/')).rejects.toThrow(/凭据/);
  });
});
