/**
 * Message templates (FR-MSG-1). Pure. A body uses only the known variables, written {{name}}; rendering
 * fills every one or refuses (no message ever goes out with a hole or a stray placeholder).
 */
export const VARIABLES = [
  "ten_khach",
  "ma_don",
  "tien_cod",
  "ten_shop",
] as const;
export type Variable = (typeof VARIABLES)[number];

const PLACEHOLDER = /\{\{\s*([a-z_]+)\s*\}\}/g;

export function variablesOf(body: string): string[] {
  return [...new Set([...body.matchAll(PLACEHOLDER)].map((m) => m[1]!))];
}

export type TemplateCheck =
  | { ok: true; variables: Variable[] }
  | { ok: false; code: "UNKNOWN_VARIABLE" | "EMPTY_BODY"; detail: string[] };

export function checkTemplate(body: string): TemplateCheck {
  if (body.trim() === "") return { ok: false, code: "EMPTY_BODY", detail: [] };
  const used = variablesOf(body);
  const unknown = used.filter(
    (v) => !(VARIABLES as readonly string[]).includes(v),
  );
  if (unknown.length > 0)
    return { ok: false, code: "UNKNOWN_VARIABLE", detail: unknown };
  return { ok: true, variables: used as Variable[] };
}

/** A reworded body (the AI's draft) may only use the variables the template already had. */
export function sameVariables(original: string, reworded: string): boolean {
  const a = new Set(variablesOf(original));
  const b = variablesOf(reworded);
  return b.every((v) => a.has(v)) && [...a].every((v) => b.includes(v));
}

export type Rendered =
  | { ok: true; text: string }
  | { ok: false; code: "MISSING_VALUE"; detail: string[] };

export function render(
  body: string,
  values: Partial<Record<Variable, string>>,
): Rendered {
  const missing = variablesOf(body).filter((v) => !values[v as Variable]);
  if (missing.length > 0)
    return { ok: false, code: "MISSING_VALUE", detail: missing };
  return {
    ok: true,
    text: body.replace(
      PLACEHOLDER,
      (_, name: string) => values[name as Variable]!,
    ),
  };
}

/** Whole đồng as text, grouped with dots ("300.000 ₫"); never through a float. */
export function formatVnd(decimal: string): string {
  return `${decimal.replace(/\B(?=(\d{3})+(?!\d))/g, ".")} ₫`;
}

export type ConsentAction = "GRANTED" | "WITHDRAWN";

/** The latest consent record for (purpose, channel) wins; none = no consent (AUTOMATION_WORKFLOWS §7). */
export function consentAllows(
  records: readonly {
    purpose: string;
    channel: string;
    action: ConsentAction;
    recordedAt: Date;
  }[],
  purpose: string,
  channel: string,
): boolean {
  const latest = records
    .filter((r) => r.purpose === purpose && r.channel === channel)
    .sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime())[0];
  return latest?.action === "GRANTED";
}
