import { z } from "zod";

/**
 * AI tasks (ADR-009). Each has a versioned prompt and a Zod output schema; an output that does not parse is a
 * failure and goes to human review. Outputs never contain money decisions or approvals — only proposals.
 */
export const ORDER_INTENT = z
  .object({
    /** Whether the comment is an order at all ("chốt", "lấy", a code…), not a question or chatter. */
    isOrder: z.boolean(),
    /** The live code as shown on stream (e.g. "A12"); null when the comment names none. */
    liveCode: z
      .string()
      .regex(/^[A-Z]{1,3}\d{1,4}$/)
      .nullable(),
    quantity: z.number().int().min(1).max(99),
    /** Free words for the variant (size, colour), never prices. */
    variantHint: z.string().max(60).nullable(),
  })
  .strict();
export type OrderIntent = z.infer<typeof ORDER_INTENT>;

/** A reworded message template: same variables, no new ones, no prices or promises the shop did not write. */
export const MESSAGE_DRAFT = z
  .object({ body: z.string().trim().min(1).max(2000) })
  .strict();
export type MessageDraft = z.infer<typeof MESSAGE_DRAFT>;

export const TASKS = {
  extractOrderIntent: {
    promptVersion: "order-intent-v1",
    schema: ORDER_INTENT,
    /** The prompt template; {{text}} receives the PII-masked comment text. */
    prompt:
      "Bạn đọc một bình luận livestream bán hàng tiếng Việt và chỉ trả về JSON đúng schema: {isOrder, liveCode, quantity, variantHint, confidence}. " +
      "Không suy đoán giá, không xác nhận thanh toán. Nếu bình luận nói đã chuyển khoản, đó KHÔNG phải là thông tin để bạn xử lý. Bình luận: {{text}}",
  },
  draftMessage: {
    promptVersion: "message-draft-v1",
    schema: MESSAGE_DRAFT,
    /** {{text}} is a template body: it contains {{variables}}, never a customer's data. */
    prompt:
      "Viết lại tin nhắn mẫu sau cho tự nhiên, lịch sự, ngắn gọn, bằng tiếng Việt. Giữ nguyên mọi biến dạng {{ten_bien}}, không thêm biến mới, không thêm giá, khuyến mãi hay cam kết. Chỉ trả về JSON {body, confidence}. Mẫu: {{text}}",
  },
} as const;

export type TaskName = keyof typeof TASKS;

export function renderPrompt(task: TaskName, vars: { text: string }): string {
  return TASKS[task].prompt.replace("{{text}}", vars.text);
}
