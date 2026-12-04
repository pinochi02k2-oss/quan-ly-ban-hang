/**
 * Address validation rules (EXCEL_EXPORT_SPECIFICATION §2.4, ADDR-01..04). Pure: the caller looks the
 * codes up in the active administrative dataset and passes the facts in.
 *
 *  INVALID       — cannot be delivered as written: no address, unknown province or ward, or a ward
 *                  that is not in the given province.
 *  NEEDS_REVIEW  — a person should look: no dataset loaded, a legacy district code (districts no
 *                  longer exist after 2025), a very short street line, or no mapping for the carrier.
 *  VALID         — none of the above.
 */
export type AddressResult = 'VALID' | 'NEEDS_REVIEW' | 'INVALID';
export type AddressReason =
  | 'ADDRESS_MISSING'
  | 'PROVINCE_UNKNOWN'
  | 'WARD_UNKNOWN'
  | 'WARD_NOT_IN_PROVINCE'
  | 'DATASET_UNAVAILABLE'
  | 'LEGACY_DISTRICT_CODE'
  | 'ADDRESS_LINE_TOO_SHORT'
  | 'CARRIER_MAPPING_MISSING';

const INVALID: ReadonlySet<AddressReason> = new Set(['ADDRESS_MISSING', 'PROVINCE_UNKNOWN', 'WARD_UNKNOWN', 'WARD_NOT_IN_PROVINCE']);
/** Shorter than this, a street line ("12") is almost certainly incomplete. */
export const MIN_LINE_LENGTH = 6;

export interface AddressToJudge {
  provinceCode: string;
  districtCode: string | null;
  wardCode: string;
  line: string;
}

export interface DatasetFacts {
  /** null when no administrative dataset is active. */
  datasetVersion: string | null;
  provinceKnown: boolean;
  /** The province the ward belongs to, or null when the ward code is unknown. */
  wardProvinceCode: string | null;
  /** Only when a carrier was asked for: whether that carrier has a mapping for the ward. */
  carrierMapped?: boolean;
}

export function judgeAddress(a: AddressToJudge | null, f: DatasetFacts): { result: AddressResult; reasons: AddressReason[] } {
  const reasons: AddressReason[] = [];
  if (!a) reasons.push('ADDRESS_MISSING');
  else {
    if (f.datasetVersion === null) reasons.push('DATASET_UNAVAILABLE');
    else {
      if (!f.provinceKnown) reasons.push('PROVINCE_UNKNOWN');
      if (f.wardProvinceCode === null) reasons.push('WARD_UNKNOWN');
      else if (f.provinceKnown && f.wardProvinceCode !== a.provinceCode) reasons.push('WARD_NOT_IN_PROVINCE');
      if (f.carrierMapped === false && f.wardProvinceCode !== null) reasons.push('CARRIER_MAPPING_MISSING');
    }
    if (a.districtCode !== null) reasons.push('LEGACY_DISTRICT_CODE');
    if (a.line.trim().length < MIN_LINE_LENGTH) reasons.push('ADDRESS_LINE_TOO_SHORT');
  }
  const result: AddressResult = reasons.some((r) => INVALID.has(r)) ? 'INVALID' : reasons.length > 0 ? 'NEEDS_REVIEW' : 'VALID';
  return { result, reasons };
}
