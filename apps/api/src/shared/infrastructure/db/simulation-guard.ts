/**
 * True only for the refusal of forbid_simulated_in_production() (migrations 0011 and 0040). It shares SQLSTATE 42501 with
 * row-level security and missing grants, which must stay internal errors (G-5, ADR-016 §3.9), so the message is checked too.
 */
export function isSimulationGuardRefusal(err: unknown): boolean {
  return err instanceof Error && 'code' in err && err.code === '42501' && err.message.startsWith('simulated data is not allowed in production');
}
