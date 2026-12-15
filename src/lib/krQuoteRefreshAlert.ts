export interface KrQuoteRefreshFailure {
  ticker: string;
  name?: string;
  message: string;
}

function labelOf(failure: KrQuoteRefreshFailure): string {
  const name = failure.name?.trim();
  return name ? `${failure.ticker} ${name}` : failure.ticker;
}

/** 시세 갱신 alert. 실패 종목과 같은 이유는 한 줄로 모은다. */
export function formatKrQuoteRefreshAlert(
  ok: number,
  failures: KrQuoteRefreshFailure[],
): string {
  const count = failures.length;
  const head =
    ok === 0
      ? `시세를 가져오지 못했습니다(${count}건). 네트워크·배포 환경의 시세 프록시(/api/kr-quote)를 확인해 주세요.`
      : `시세 갱신: 성공 ${ok}건, 실패 ${count}건`;
  if (count === 0) return head;

  const messages = new Set(failures.map((failure) => failure.message));
  const shown = failures.slice(0, 8);
  const lines = shown.map((failure) =>
    messages.size === 1
      ? `· ${labelOf(failure)}`
      : `· ${labelOf(failure)} — ${failure.message}`,
  );
  const shared = messages.size === 1 ? `\n${[...messages][0]}` : '';
  const more = count > shown.length ? `\n· 외 ${count - shown.length}건` : '';
  return `${head}${shared}\n${lines.join('\n')}${more}`;
}
