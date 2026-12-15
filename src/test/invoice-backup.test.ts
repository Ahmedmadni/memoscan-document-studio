import { describe, expect, it } from "vitest";
import { decodeInvoiceBackup, encodeInvoiceBackup } from "../lib/invoice-backup";

const record = {
  id: "invoice-1",
  createdAt: 1000,
  sellerName: "مورد",
  vatNumber: "300000000000003",
  timestamp: "2026-12-14T00:00:00Z",
  totalWithVat: "115.00",
  vatAmount: "15.00",
};

describe("invoice backup", () => {
  it("round trips Arabic invoice fields", () => {
    expect(decodeInvoiceBackup(encodeInvoiceBackup([record]))).toEqual([record]);
  });

  it("rejects duplicate ids and invalid amounts", () => {
    expect(() => decodeInvoiceBackup(encodeInvoiceBackup([record, record]))).toThrow();
    expect(() =>
      decodeInvoiceBackup(encodeInvoiceBackup([{ ...record, vatAmount: "invalid" }])),
    ).toThrow();
  });

  it("rejects unsupported backup versions", () => {
    expect(() =>
      decodeInvoiceBackup('{"format":"waraqah-invoices","version":2,"records":[]}'),
    ).toThrow();
  });
});
