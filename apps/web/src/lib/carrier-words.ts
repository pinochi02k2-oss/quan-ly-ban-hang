/**
 * Why a carrier row has no clear result: the codes that LSC itself sets when it asks a carrier about a row (`lookup-schedule.ts` of the API). The
 * same code is the reason of a request that the system opened. A code of the carrier, and a reason that a person typed, stay as they are.
 */
const LOOKUP_TEXT: Readonly<Record<string, string>> = {
  LOOKUP_NOT_POSSIBLE: 'Chưa hỏi được hãng: tài khoản gửi hàng đã tắt hoặc không dùng được. LSC thử lại mỗi giờ.',
  LOOKUP_ERROR: 'Hỏi hãng bị lỗi. LSC thử lại mỗi giờ.',
  LOOKUP_THRESHOLD_NO_ACCOUNT: 'Đã quá 24 giờ mà không hỏi được hãng vì tài khoản gửi hàng không dùng được. Cần người xem trên cổng của hãng.',
  LOOKUP_THRESHOLD_ERROR: 'Đã quá 24 giờ mà lần nào hỏi hãng cũng lỗi. Cần người xem trên cổng của hãng.',
};
export const carrierCodeText = (code: string): string => (Object.hasOwn(LOOKUP_TEXT, code) ? LOOKUP_TEXT[code]! : code);
