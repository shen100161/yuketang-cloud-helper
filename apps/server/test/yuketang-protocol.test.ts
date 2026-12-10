import { parseDynamicQrCheckInUrl } from '@ykt/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { YuketangHttpClient } from '../src/yuketang/client.js';
import { computeHomeworkContentHash, fetchCourseHomeworks } from '../src/yuketang/homework.js';
import { YktLessonEntryError } from '../src/yuketang/types.js';
import { MockYuketangServer } from './mock-ykt-server.js';

describe('Rain Classroom protocol: 50400 ID compat, 50070 dynamic QR, homework sync', () => {
  let mock: MockYuketangServer;
  let client: YuketangHttpClient;

  beforeEach(async () => {
    mock = new MockYuketangServer();
    await mock.start();
    client = new YuketangHttpClient({
      endpointResolver: () => ({ httpBase: mock.httpBase, wsBase: mock.wsBase }),
    });
  });

  afterEach(async () => {
    await mock.stop();
  });

  it('retries checkin once with string lessonId when numeric lessonId hits HTTP 400 / 50400', async () => {
    mock.checkinBehavior = 'REQUIRE_STRING_ID';
    const access = await client.checkInLesson('changjiang.yuketang.cn', 'mock-sess', {
      id: '123456',
      rawId: 123456,
      classroomId: 'cls-101',
      courseName: '高等数学',
    });

    expect(access.lessonToken).toBe('mock-lesson-token');
    expect(access.bearer).toBe('mock-bearer-token');
    expect(mock.checkinAttempts).toEqual([{ lessonId: 123456 }, { lessonId: '123456' }]);
  });

  it('classifies HTTP 400 / 50070 as DYNAMIC_QR without pretending check-in succeeded', async () => {
    mock.checkinBehavior = 'DYNAMIC_QR_50070';
    await expect(
      client.checkInLesson('changjiang.yuketang.cn', 'mock-sess', {
        id: '123456',
        rawId: 123456,
        classroomId: 'cls-101',
        courseName: '高等数学',
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof YktLessonEntryError && err.issue === 'DYNAMIC_QR');
  });

  it('fetches both QUIZ (type=4) and EXERCISE (type=19) homeworks with stable content hash', async () => {
    mock.homeworkActivities = [
      { type: 4, courseware_id: 'quiz-1', title: '第一章课后作业', deadline: 1796000000 },
      { type: 19, courseware_id: 'leaf-2', sku_id: 'sku-9', title: '第二章练习', deadline: 1796100000 },
      { type: 2, courseware_id: 'notice-3', title: '普通通知不混入作业' },
    ];
    mock.quizDetails.set('quiz-1', { title: '第一章课后作业', problem_count: 5, description: '<p>完成书后习题</p>' });
    mock.leafDetails.set('leaf-2', { name: '第二章练习', sku_id: 'sku-9', content_info: { leaf_type_id: 'ex-2' } });
    mock.exerciseDetails.set('ex-2', {
      problems: [{ content: { Body: '<p>求极限 lim(x->0) sin(x)/x</p>' } }],
    });

    const items = await fetchCourseHomeworks(client, 'changjiang.yuketang.cn', 'mock-sess', {
      classroomId: 'cls-101',
      courseName: '高等数学',
      classroomName: '1班',
      teacherName: '张老师',
    });

    expect(items).toHaveLength(2);
    expect(items[0]?.hwType).toBe('QUIZ');
    expect(items[0]?.contentSummary).toContain('共 5 题');
    expect(items[1]?.hwType).toBe('EXERCISE');
    expect(items[1]?.contentSummary).toContain('求极限');

    const hashA = computeHomeworkContentHash(items[0]!);
    const hashB = computeHomeworkContentHash({ ...items[0]!, title: '第一章课后作业（延期）' });
    expect(hashA).not.toBe(hashB);
  });

  it('strictly validates official Yuketang dynamic QR check-in URLs and rejects foreign hosts', () => {
    const valid = parseDynamicQrCheckInUrl(
      'https://www.yuketang.cn/api/v3/lesson/check-in/dynamic-qr-code?c=DEMO_CODE&t=1796890707244&s=DEMO_SIG&v=2',
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.value.domain).toBe('www.yuketang.cn');
      expect(valid.value.timestampMs).toBe(1796890707244);
    }

    const evilHost = parseDynamicQrCheckInUrl(
      'https://evil.example.com/api/v3/lesson/check-in/dynamic-qr-code?c=1&t=2&s=3&v=2',
    );
    expect(evilHost.ok).toBe(false);

    const wrongPath = parseDynamicQrCheckInUrl('https://www.yuketang.cn/other/path?c=1&t=2&s=3');
    expect(wrongPath.ok).toBe(false);

    const httpUrl = parseDynamicQrCheckInUrl(
      'http://www.yuketang.cn/api/v3/lesson/check-in/dynamic-qr-code?c=1&t=2&s=3&v=2',
    );
    expect(httpUrl.ok).toBe(false);
  });
});
