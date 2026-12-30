import type { DayActivity } from "../src/activity.ts";

// Every boundary is an instant in the viewer's time zone. A calendar day may
// contain 23, 24 or 25 hours, or even a fractional-hour transition.
export function calendar(zone: string, from: number, to: number) {
  if (!zone || zone.length > 100) throw Error("无效的显示时区");
  let date: Intl.DateTimeFormat, hour: Intl.DateTimeFormat;
  try {
    date = new Intl.DateTimeFormat("sv-SE", {timeZone: zone, year:"numeric", month:"2-digit", day:"2-digit"});
    hour = new Intl.DateTimeFormat("en-GB", {timeZone: zone, hour:"2-digit", hourCycle:"h23"});
  } catch {
    throw Error("无法识别显示时区");
  }
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to < from ||
      Math.max(Math.abs(from),Math.abs(to)) > 8640000000000000 || to-from > 36600 * 86400000) {
    throw Error("请选择有效的统计日期范围");
  }
  const starts: number[] = [];
  const days: DayActivity[] = [];
  let start = from;
  while (start <= to) {
    const day = date.format(start);
    days.push({day, onlineMs:0, activeMs:0, distance:0});
    starts.push(start);
    // After the first boundary, most midnights are exactly one UTC day apart.
    const guess = start + 86400000;
    if (starts.length > 1 && guess <= to && date.format(guess-1) === day && date.format(guess) !== day) {
      start = guess;
      continue;
    }
    let low = start, high = Math.min(start + 48*3600000, to);
    if (date.format(high) === day) break;
    while (high-low > 1) {
      const mid = low + Math.floor((high-low)/2);
      if (date.format(mid) === day) low = mid;
      else high = mid;
    }
    start = high;
  }
  function index(t: number) {
    let a = 0, b = starts.length;
    while (b-a > 1) {
      const i = (a+b) >>> 1;
      if (starts[i] <= t) a = i;
      else b = i;
    }
    return a;
  }
  function split(a: number, b: number, add: (day: DayActivity, ms: number) => void) {
    for (let i = index(a); a < b; i++) {
      const end = Math.min(b, starts[i+1] ?? b);
      add(days[i], end-a);
      a = end;
    }
  }
  return {days, starts, index, split, hour: (t: number) => Number(hour.format(t))};
}
