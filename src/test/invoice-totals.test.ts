import { describe, expect, it } from "vitest";
import {
  filterInvoices,
  invoiceTotals,
  invoiceCsv,
  possibleDuplicate,
} from "../lib/invoice-history";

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
      invoiceTotals([invoice, invoice, { ...invoice, totalWithVat: "-0.03", vatAmount: "-0.01" }]),
    ).toEqual({ count: 3, net: "0.16", vat: "0.01", total: "0.17" });
  });

  it("filters by supplier and inclusive date range", () => {
    expect(filterInvoices([invoice], "مورد", "2026-12-14", "2026-12-14")).toEqual([invoice]);
    expect(filterInvoices([invoice], "", "2026-12-15")).toEqual([]);
    expect(filterInvoices([invoice], "missing")).toEqual([]);
  });

  it("matches Arabic and Persian digits, Arabic marks and multiple search terms", () => {
    const record = { ...invoice, sellerName: "أَسْــواق الرياض" };
    expect(filterInvoices([record], "اسواق ٣٠٠٠٠٠٠٠٠٠٠٠٠٠٣")).toEqual([record]);
    expect(filterInvoices([record], "الرياض ۲۰۲۶-۱۲-۱۴")).toEqual([record]);
    expect(filterInvoices([record], "اسواق missing")).toEqual([]);
    expect(record.sellerName).toBe("أَسْــواق الرياض");
    expect(filterInvoices([record], "اسواق", "2026-12-15")).toEqual([]);
  });
});

describe("invoice export and duplicates", () => {
  it("matches equivalent decimal amounts but not different totals", () => {
    expect(possibleDuplicate([invoice], { ...invoice, totalWithVat: "0.1" })).toBe(true);
    expect(possibleDuplicate([invoice], { ...invoice, totalWithVat: "0.20" })).toBe(false);
  });

  it("escapes spreadsheet formulas and preserves Arabic", () => {
    const csv = invoiceCsv(
      [{ ...invoice, sellerName: '=HYPERLINK("x")' }, invoice],
      ["Seller", "VAT", "Date", "Net", "Tax", "Total"],
    );
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain("مورد");
    expect(csv).toContain("0.09,0.01,0.10");
  });

  it("protects compatibility-width formulas and invisible direction marks", () => {
    const sellerName = "\u200F＝1+1";
    const csv = invoiceCsv(
      [{ ...invoice, sellerName }],
      ["Seller", "VAT", "Date", "Net", "Tax", "Total"],
    );
    expect(csv).toContain(`"'${sellerName}"`);
    expect(csv).toContain("'300000000000003");
  });
});
