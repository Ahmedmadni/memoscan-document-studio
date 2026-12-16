import { describe, expect, it } from "vitest";
import { invoiceXlsx, XLSX_MIME } from "../lib/invoice-xlsx";

const invoice = {
  sellerName: '=HYPERLINK("x") & <مورد>',
  vatNumber: "300000000000003",
  timestamp: "2026-12-14T00:00:00Z",
  totalWithVat: "115.00",
  vatAmount: "15.00",
};
const headers = ["المورد", "الرقم الضريبي", "التاريخ", "الصافي", "الضريبة", "الإجمالي"];

function extractStoredParts(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const parts: Record<string, string> = {};
  let offset = 0;
  while (view.getUint32(offset, true) === 0x04034b50) {
    expect(view.getUint16(offset + 8, true)).toBe(0);
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const name = decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
    const start = offset + 30 + nameLength + extraLength;
    parts[name] = decoder.decode(bytes.subarray(start, start + size));
    offset = start + size;
  }
  expect(view.getUint32(offset, true)).toBe(0x02014b50);
  expect(view.getUint32(bytes.length - 22, true)).toBe(0x06054b50);
  return parts;
}

describe("local XLSX export", () => {
  it("writes a ZIP workbook with literal seller and VAT cells, numeric amounts and RTL view", () => {
    const parts = extractStoredParts(invoiceXlsx([invoice], headers, true));
    expect(Object.keys(parts)).toHaveLength(6);
    expect(XLSX_MIME).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    const sheet = parts["xl/worksheets/sheet1.xml"];
    expect(sheet).toContain('rightToLeft="1"');
    expect(sheet).toContain('t="inlineStr"');
    expect(sheet).toContain("=HYPERLINK(&quot;x&quot;) &amp; &lt;مورد&gt;");
    expect(sheet).not.toContain("<f>");
    expect(sheet).toContain('r="B2" s="0" t="inlineStr"');
    expect(sheet).toContain("300000000000003");
    expect(sheet).toContain('r="D2" s="1" t="n"><v>100.00</v>');
    expect(sheet).toContain('r="E2" s="1" t="n"><v>15.00</v>');
    expect(sheet).toContain('r="F2" s="1" t="n"><v>115.00</v>');
    expect(sheet).toContain('autoFilter ref="A1:F2"');
  });

  it("preserves precision for amounts beyond Excel's numeric range and handles negative adjustments", () => {
    const parts = extractStoredParts(
      invoiceXlsx(
        [
          { ...invoice, totalWithVat: "10000000000000.01", vatAmount: "0.00" },
          { ...invoice, totalWithVat: "-115.00", vatAmount: "-15.00" },
        ],
        headers,
      ),
    );
    const sheet = parts["xl/worksheets/sheet1.xml"];
    expect(sheet).toContain('r="F2" s="0" t="inlineStr"');
    expect(sheet).toContain("10000000000000.01");
    expect(sheet).toContain('r="D3" s="1" t="n"><v>-100.00</v>');
    expect(sheet).toContain('autoFilter ref="A1:F3"');
  });

  it("supports empty exports and rejects inconsistent headers", () => {
    const sheet = extractStoredParts(invoiceXlsx([], headers))["xl/worksheets/sheet1.xml"];
    expect(sheet).toContain('autoFilter ref="A1:F1"');
    expect(() => invoiceXlsx([], [])).toThrow("INVALID_HEADERS");
  });
});
