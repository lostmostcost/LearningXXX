/** A test process starts at an explicit instant and advances at normal speed. */
export function parseLabDate(value: string): number {
  const milliseconds = Date.parse(value);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(milliseconds)) {
    throw new Error('LMS test date must be an ISO timestamp with seconds and a time zone');
  }
  return milliseconds;
}

export function installLabClock(start: number): void {
  const RealDate = globalThis.Date;
  const startedAt = performance.now();
  const now = () => start + Math.floor(performance.now() - startedAt);
  globalThis.Date = new Proxy(RealDate, {
    apply: () => new RealDate(now()).toString(),
    construct: (target, args, receiver) => Reflect.construct(target, args.length ? args : [now()], receiver),
    get: (target, property, receiver) => property === 'now' ? now : Reflect.get(target, property, receiver),
  });
}
