import { SignJWT, jwtVerify } from 'jose';

export interface AuthTokenPayload {
  sub: string;
  email: string;
  role: 'USER' | 'ADMIN';
  type: 'access' | 'refresh';
}

export class JwtService {
  private readonly secret: Uint8Array;

  constructor(secret: string) {
    this.secret = new TextEncoder().encode(secret);
  }

  async signAccess(user: { id: string; email: string; role: 'USER' | 'ADMIN' }): Promise<string> {
    return new SignJWT({ email: user.email, role: user.role, type: 'access' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setIssuedAt()
      .setExpirationTime('2h')
      .sign(this.secret);
  }

  async signRefresh(user: { id: string; email: string; role: 'USER' | 'ADMIN' }): Promise<string> {
    return new SignJWT({ email: user.email, role: user.role, type: 'refresh' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setIssuedAt()
      .setExpirationTime('30d')
      .sign(this.secret);
  }

  async verify(token: string, expectedType: 'access' | 'refresh'): Promise<AuthTokenPayload> {
    const { payload } = await jwtVerify(token, this.secret);
    if (payload.type !== expectedType || typeof payload.sub !== 'string') {
      throw new Error('令牌类型无效');
    }
    return {
      sub: payload.sub,
      email: String(payload.email ?? ''),
      role: payload.role === 'ADMIN' ? 'ADMIN' : 'USER',
      type: expectedType,
    };
  }
}
