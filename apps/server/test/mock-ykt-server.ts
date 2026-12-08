import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

export interface MockSubmittedAnswer {
  problemId: string | number;
  problemType: number;
  result: unknown;
}

export class MockYuketangServer {
  private server: http.Server;
  private wss: WebSocketServer;
  private clients = new Set<WebSocket>();

  public httpBase = '';
  public wsBase = '';

  public activeLessons: Array<{ lessonId: number | string; classroomId: string; courseName: string }> = [];
  public checkinBehavior: 'OK' | 'REQUIRE_STRING_ID' | 'DYNAMIC_QR_50070' = 'OK';
  public checkinAttempts: Array<{ lessonId: unknown }> = [];
  public slides: Array<Record<string, unknown>> = [];
  public submittedAnswers: MockSubmittedAnswer[] = [];
  public homeworkActivities: Array<Record<string, unknown>> = [];
  public quizDetails = new Map<string, Record<string, unknown>>();
  public leafDetails = new Map<string, Record<string, unknown>>();
  public exerciseDetails = new Map<string, Record<string, unknown>>();

  constructor() {
    this.server = http.createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    this.wss = new WebSocketServer({ server: this.server, path: '/wsapp/' });
    this.wss.on('connection', (ws) => {
      this.clients.add(ws);
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as { op?: string };
          if (msg.op === 'hello') {
            ws.send(
              JSON.stringify({
                op: 'hello',
                presentation: 'pres-1',
                timeline: [{ pres: 'pres-1' }],
                unlockedproblem: [],
                dt: Date.now(),
              }),
            );
          }
        } catch {
          // ignore
        }
      });
      ws.on('close', () => this.clients.delete(ws));
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    const port = (this.server.address() as AddressInfo).port;
    this.httpBase = `http://127.0.0.1:${port}`;
    this.wsBase = `ws://127.0.0.1:${port}`;
  }

  async stop(): Promise<void> {
    for (const c of this.clients) c.terminate();
    this.clients.clear();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  broadcast(payload: Record<string, unknown>): void {
    const raw = JSON.stringify(payload);
    for (const c of this.clients) {
      if (c.readyState === 1) c.send(raw);
    }
  }

  private async readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const text = Buffer.concat(chunks).toString('utf8');
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  }

  private sendJson(res: http.ServerResponse, status: number, body: Record<string, unknown>, extraHeaders?: Record<string, string>) {
    res.writeHead(status, { 'Content-Type': 'application/json', ...(extraHeaders ?? {}) });
    res.end(JSON.stringify(body));
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.httpBase);
    const pathname = url.pathname;

    if (pathname === '/api/v3/user/basic-info') {
      return this.sendJson(res, 200, { code: 0, data: { id: 9001, name: '测试同学' } });
    }

    if (pathname === '/v2/api/web/courses/list') {
      return this.sendJson(res, 200, {
        code: 0,
        data: {
          list: [
            {
              classroom_id: 'cls-101',
              name: '2026秋-1班',
              course: { name: '高等数学' },
              teacher: { name: '张老师' },
            },
          ],
        },
      });
    }

    if (pathname === '/api/v3/classroom/on-lesson-upcoming-exam') {
      return this.sendJson(res, 200, {
        code: 0,
        data: { onLessonClassrooms: this.activeLessons },
      });
    }

    if (pathname === '/api/v3/lesson/checkin' && req.method === 'POST') {
      const body = await this.readBody(req);
      this.checkinAttempts.push({ lessonId: body.lessonId });

      if (this.checkinBehavior === 'DYNAMIC_QR_50070') {
        return this.sendJson(res, 400, { code: 50070, msg: 'dynamic qr required' });
      }
      if (this.checkinBehavior === 'REQUIRE_STRING_ID' && typeof body.lessonId === 'number') {
        return this.sendJson(res, 400, { code: 50400, msg: 'cannot unmarshal number into Go value of type string' });
      }
      return this.sendJson(
        res,
        200,
        { code: 0, data: { lessonToken: 'mock-lesson-token' } },
        { 'Set-Auth': 'mock-bearer-token' },
      );
    }

    if (pathname === '/api/v3/lesson/presentation/fetch') {
      return this.sendJson(res, 200, { code: 0, data: { slides: this.slides } });
    }

    if (pathname === '/api/v3/lesson/problem/answer' && req.method === 'POST') {
      const body = await this.readBody(req);
      this.submittedAnswers.push({
        problemId: body.problemId as string | number,
        problemType: Number(body.problemType),
        result: body.result,
      });
      // 标记对应题目为已答
      for (const s of this.slides) {
        const p = s.problem as Record<string, unknown> | undefined;
        if (p && String(p.problemId) === String(body.problemId)) {
          p.result = body.result;
        }
      }
      return this.sendJson(res, 200, { code: 0, data: {} });
    }

    if (pathname.startsWith('/v2/api/web/logs/learn/')) {
      return this.sendJson(res, 200, { code: 0, data: { activities: this.homeworkActivities } });
    }

    if (pathname === '/v2/api/web/quiz/quiz_info') {
      const qid = url.searchParams.get('quiz_id') ?? '';
      return this.sendJson(res, 200, { code: 0, data: { quiz: this.quizDetails.get(qid) ?? {} } });
    }

    if (pathname.startsWith('/mooc-api/v1/lms/learn/leaf_info/')) {
      const parts = pathname.split('/').filter(Boolean);
      const leafId = parts[parts.length - 1] ?? '';
      return this.sendJson(res, 200, { code: 0, data: this.leafDetails.get(leafId) ?? {} });
    }

    if (pathname.startsWith('/mooc-api/v1/lms/exercise/get_exercise_list/')) {
      const parts = pathname.split('/').filter(Boolean);
      const exId = parts[parts.length - 2] ?? '';
      return this.sendJson(res, 200, { code: 0, data: this.exerciseDetails.get(exId) ?? { problems: [] } });
    }

    if (pathname.startsWith('/slides/')) {
      // 返回最小合法 1x1 PNG
      const tinyPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
        'base64',
      );
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(tinyPng.length) });
      res.end(tinyPng);
      return;
    }

    this.sendJson(res, 404, { code: 404, msg: 'not found' });
  }
}
