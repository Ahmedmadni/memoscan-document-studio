import type { InvoiceRecord } from "./db";
import { decodeZatcaTlvBase64, encodeZatcaTlvBase64 } from "./zatca";

export function encodeInvoiceBackup(records: InvoiceRecord[]) {
  return JSON.stringify({ format: "waraqah-invoices", version: 1, records });
}

export function decodeInvoiceBackup(raw: string): InvoiceRecord[] {
  if (raw.length > 10_000_000) throw new Error("BACKUP_TOO_LARGE");
  const value = JSON.parse(raw);
  if (
    value?.format !== "waraqah-invoices" ||
    value.version !== 1 ||
    !Array.isArray(value.records) ||
    value.records.length > 20000
  ) {
    throw new Error("INVALID_BACKUP");
  }
  const ids = new Set<string>();
  return value.records.map((record: InvoiceRecord) => {
    if (
      !record ||
      typeof record.id !== "string" ||
      !record.id ||
      record.id.length > 128 ||
      ids.has(record.id) ||
      !Number.isSafeInteger(record.createdAt) ||
      record.createdAt < 0
    ) {
      throw new Error("INVALID_BACKUP");
    }
    const data = decodeZatcaTlvBase64(encodeZatcaTlvBase64(record));
    if (!data) throw new Error("INVALID_BACKUP");
    ids.add(record.id);
    return { ...data, id: record.id, createdAt: record.createdAt };
  });
}
