import { describe, expect, it } from "vitest";
import { filterInvoices, invoiceTotals } from "../lib/invoice-history";

const invoice = {
  sellerName: "مورد",
  vatNumber: "300000000000003",
  timestamp: "2026-12-14T00:00:00Z",
  totalWithVat: "0.10",
  vatAmount: "0.01",
};

describe("invoice history calculations", () => {
  it("sums exact decimal amounts including negative adjustments", () => {
    expect(
      invoiceTotals([
        invoice,
        invoice,
        { ...invoice, totalWithVat: "-0.03", vatAmount: "-0.01" },
      ]),
    ).toEqual({ count: 3, net: "0.16", vat: "0.01", total: "0.17" });
  });

  it("filters by supplier and inclusive date range", () => {
    expect(filterInvoices([invoice], "مورد", "2026-12-14", "2026-12-14")).toEqual([invoice]);
    expect(filterInvoices([invoice], "", "2026-12-15")).toEqual([]);
    expect(filterInvoices([invoice], "missing")).toEqual([]);
  });
});
