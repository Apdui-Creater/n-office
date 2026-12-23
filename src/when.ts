const two = (value: number) => String(value).padStart(2, '0');

/** 목록에 적을 때. 오늘과 어제는 시각까지, 그 앞은 날짜만 적는다. */
export function when(at: number | null, now = new Date()): string {
  if (at === null) return '';
  const time = new Date(at);
  const clock = `${two(time.getHours())}:${two(time.getMinutes())}`;
  const day = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).getTime();
  const start = new Date(time.getFullYear(), time.getMonth(), time.getDate()).getTime();
  if (start === day(0)) return `오늘 ${clock}`;
  if (start === day(1)) return `어제 ${clock}`;
  return `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())}`;
}
