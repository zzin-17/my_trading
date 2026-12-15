import { describe, expect, it } from 'vitest';
import { formatKrQuoteRefreshAlert } from './krQuoteRefreshAlert';

describe('formatKrQuoteRefreshAlert', () => {
  it('같은 실패 이유는 한 줄로 모으고 종목만 나열한다', () => {
    const text = formatKrQuoteRefreshAlert(96, [
      { ticker: '005930', name: '삼성전자', message: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' },
      { ticker: '000660', name: 'SK하이닉스', message: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' },
    ]);
    expect(text).toBe(
      [
        '시세 갱신: 성공 96건, 실패 2건',
        '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.',
        '· 005930 삼성전자',
        '· 000660 SK하이닉스',
      ].join('\n'),
    );
  });

  it('이유가 다르면 종목 옆에 이유를 붙인다', () => {
    const text = formatKrQuoteRefreshAlert(1, [
      { ticker: '123456', message: '시세 파싱 실패' },
      { ticker: '999999', name: '없는종목', message: '시세 조회 실패' },
    ]);
    expect(text).toContain('· 123456 — 시세 파싱 실패');
    expect(text).toContain('· 999999 없는종목 — 시세 조회 실패');
  });

  it('전부 실패하면 프록시 안내를 앞에 둔다', () => {
    const text = formatKrQuoteRefreshAlert(0, [
      { ticker: '005930', name: '삼성전자', message: '시세 조회 실패' },
    ]);
    expect(text.startsWith('시세를 가져오지 못했습니다(1건)')).toBe(true);
    expect(text).toContain('· 005930 삼성전자');
  });
});
