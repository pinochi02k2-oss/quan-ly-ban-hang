/** The API refuses a typed reason with contact data (`CONTACT_DATA_IN_NOTE`): it is copied into the audit log, where nothing can be erased. */
export const CONTACT_DATA_ERROR_TEXT = {
  CONTACT_DATA_IN_NOTE: 'Lý do không được có số điện thoại, e-mail hay dãy số dài, vì nó được lưu mãi trong nhật ký. Hãy viết lại rồi gửi lại.',
} as const;
