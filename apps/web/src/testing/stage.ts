type React = typeof import('react');

/**
 * React forgets what a component keeps as soon as its markup is made, and without a browser it runs no effects. On a stage both are there,
 * so that a test can press a button and look again (`onStage` in `markup.ts`). A test file that uses one has to say so:
 *
 *   vi.mock('react', async (original) => (await import('…/testing/stage')).withStage(await original()));
 *
 * Nothing here may import React itself: this file is loaded while React is being replaced.
 */
export interface Stage {
  /** What each hook keeps, in the order in which the component calls them. */
  kept: unknown[];
  next: number;
  changed: boolean;
  effects: (() => void)[];
}
/** The stage of the component that is being made at this moment. For all others React does what it always does. */
export const now: { stage: Stage | null } = { stage: null };

interface Effect {
  after?: readonly unknown[];
  stop?: unknown;
}
const same = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) => a !== undefined && b !== undefined && a.every((x, n) => Object.is(x, b[n]));
/** Which place this call of a hook has. */
function placeOf(stage: Stage, first: () => unknown): number {
  const n = stage.next++;
  if (!(n in stage.kept)) stage.kept[n] = first();
  return n;
}

export function withStage(react: React): React {
  const hooks = {
    useState(first: unknown) {
      const { stage } = now;
      if (!stage) return react.useState(first);
      const n = placeOf(stage, () => (typeof first === 'function' ? (first as () => unknown)() : first));
      const set = (to: unknown) => {
        const value = typeof to === 'function' ? (to as (before: unknown) => unknown)(stage.kept[n]) : to;
        if (Object.is(value, stage.kept[n])) return;
        stage.kept[n] = value;
        stage.changed = true;
      };
      return [stage.kept[n], set];
    },
    useRef(first: unknown) {
      const { stage } = now;
      return stage ? stage.kept[placeOf(stage, () => ({ current: first }))] : react.useRef(first);
    },
    useEffect(effect: () => unknown, after?: readonly unknown[]) {
      const { stage } = now;
      if (!stage) return react.useEffect(effect as () => void, after);
      const n = placeOf(stage, () => ({}));
      const last = stage.kept[n] as Effect;
      if (same(last.after, after)) return;
      stage.effects.push(() => {
        if (typeof last.stop === 'function') (last.stop as () => void)();
        stage.kept[n] = { after, stop: effect() } satisfies Effect;
      });
    },
  };
  return { ...react, ...(hooks as unknown as Partial<React>) };
}
