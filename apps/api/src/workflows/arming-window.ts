let last = Date.parse("2100-01-01T00:00:00.000Z");
/** For tests: a clock value no earlier test in this process has armed a sweep near, because one
 * isolate, and so one test process, has a single arming guard. */
export function nextArmingWindow(): number { last += 86_400_000; return last; }
