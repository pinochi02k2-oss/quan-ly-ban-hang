/** Time source, injectable so tests can control it. */
export abstract class Clock {
  /** Milliseconds since the Unix epoch. */
  abstract now(): number;
}

export class SystemClock extends Clock {
  now(): number {
    return Date.now();
  }
}

export class FunctionClock extends Clock {
  constructor(private readonly fn: () => number) {
    super();
  }
  now(): number {
    return this.fn();
  }
}
