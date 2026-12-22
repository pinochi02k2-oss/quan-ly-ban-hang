/**
 * Which variants a person may choose for a review item (ADR-016 §3.3 point 7): the parser's candidates, or, when it
 * gave none, the lineup of the livestream. A stored result without a readable list counts as "none": a comment outside
 * the live has no result at all, and a sure parse whose line was refused has no candidates.
 */
export type AllowedVariants = { by: 'CANDIDATES'; variantIds: readonly string[] } | { by: 'LINEUP' };

export function allowedVariants(parseResult: unknown): AllowedVariants {
  const ids = typeof parseResult === 'object' && parseResult !== null && 'candidateVariantIds' in parseResult ? parseResult.candidateVariantIds : undefined;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id): id is string => typeof id === 'string')) return { by: 'LINEUP' };
  return { by: 'CANDIDATES', variantIds: ids };
}
