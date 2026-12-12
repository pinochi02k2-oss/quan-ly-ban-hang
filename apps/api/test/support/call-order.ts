/**
 * STP-08 helper: records, in call order, the named methods of the singletons of the running Nest app (the same technique as the
 * File B start order test). A spy only notes the call and then calls the original.
 */
export function recordCalls() {
  const seen: string[] = [];
  const restores: (() => void)[] = [];
  const spy = <T extends object>(obj: T, key: keyof T, name: string, when: (args: unknown[]) => boolean = () => true) => {
    const original = (obj[key] as (...a: unknown[]) => Promise<unknown>).bind(obj);
    (obj as Record<string, unknown>)[key as string] = async (...args: unknown[]) => {
      if (when(args)) seen.push(name);
      return original(...args);
    };
    restores.push(() => ((obj as Record<string, unknown>)[key as string] = original));
  };
  return { seen, spy, restore: () => restores.forEach((r) => r()) };
}
/** Index of the first call named `name`, or -1. */
export const firstOf = (seen: readonly string[], name: string) => seen.indexOf(name);
