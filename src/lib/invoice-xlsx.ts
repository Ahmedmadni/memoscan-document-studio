import { invoiceTotals } from "./invoice-history";
import type { ZatcaInvoiceData } from "./zatca";

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const xmlDeclaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const sheetNs = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const relNs = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageRelNs = "http://schemas.openxmlformats.org/package/2006/relationships";

/** Escape the cell content as literal OOXML text, never as a formula. */
function xmlText(value: string): string {
  const literal = value.replace(/_x[0-9a-f]{4}_/gi, (match) => "_x005F_" + match.slice(1));
  return Array.from(literal, (char) => {
    const code = char.codePointAt(0)!;
    if (
      (code < 32 && code !== 9 && code !== 10) ||
      code === 0xfffe ||
      code === 0xffff ||
      (code >= 0xd800 && code <= 0xdfff)
    ) {
      return "_x" + code.toString(16).toUpperCase().padStart(4, "0") + "_";
    }
    return char;
  })
    .join("")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function textCell(ref: string, value: string, style = 0): string {
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
}

/** Excel keeps 15 significant digits; greater amounts remain exact text, not rounded numbers. */
function moneyCell(ref: string, value: string): string {
  if (!/^-?\d{1,13}\.\d{2}$/.test(value)) return textCell(ref, value);
  return `<c r="${ref}" s="1" t="n"><v>${value}</v></c>`;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  return crc >>> 0;
});

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

/** A small, store-only ZIP writer for the fixed workbook parts (no ZIP64 or user paths). */
function zipParts(parts: Record<string, string>): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const entries = Object.entries(parts).map(([name, content]) => {
    const bytes = encoder.encode(content);
    return { name: encoder.encode(name), bytes, crc: crc32(bytes), offset: 0 };
  });
  const localSize = entries.reduce(
    (sum, entry) => sum + 30 + entry.name.length + entry.bytes.length,
    0,
  );
  const centralSize = entries.reduce((sum, entry) => sum + 46 + entry.name.length, 0);
  const size = localSize + centralSize + 22;
  if (size > 0xffffffff) throw new Error("WORKBOOK_TOO_LARGE");
  const output = new Uint8Array(size);
  const view = new DataView(output.buffer);
  let cursor = 0;
  const u16 = (value: number) => {
    view.setUint16(cursor, value, true);
    cursor += 2;
  };
  const u32 = (value: number) => {
    view.setUint32(cursor, value, true);
    cursor += 4;
  };
  const write = (value: Uint8Array) => {
    output.set(value, cursor);
    cursor += value.length;
  };
  for (const entry of entries) {
    entry.offset = cursor;
    u32(0x04034b50);
    u16(20);
    u16(0x0800);
    u16(0);
    u16(0);
    u16(0x21);
    u32(entry.crc);
    u32(entry.bytes.length);
    u32(entry.bytes.length);
    u16(entry.name.length);
    u16(0);
    write(entry.name);
    write(entry.bytes);
  }
  for (const entry of entries) {
    u32(0x02014b50);
    u16(20);
    u16(20);
    u16(0x0800);
    u16(0);
    u16(0);
    u16(0x21);
    u32(entry.crc);
    u32(entry.bytes.length);
    u32(entry.bytes.length);
    u16(entry.name.length);
    u16(0);
    u16(0);
    u16(0);
    u16(0);
    u32(0);
    u32(entry.offset);
    write(entry.name);
  }
  u32(0x06054b50);
  u16(0);
  u16(0);
  u16(entries.length);
  u16(entries.length);
  u32(centralSize);
  u32(localSize);
  u16(0);
  return output;
}

export function invoiceXlsx(
  records: ZatcaInvoiceData[],
  headers: string[],
  rtl = false,
): Uint8Array<ArrayBuffer> {
  if (headers.length !== 6) throw new Error("INVALID_HEADERS");
  if (records.length >= 1_048_576) throw new Error("WORKBOOK_TOO_LARGE");
  const columns = ["A", "B", "C", "D", "E", "F"];
  const rows = [
    `<row r="1">${headers.map((header, index) => textCell(columns[index] + "1", header, 2)).join("")}</row>`,
  ];
  records.forEach((record, index) => {
    const row = index + 2;
    const totals = invoiceTotals([record]);
    rows.push(
      `<row r="${row}">${textCell("A" + row, record.sellerName)}${textCell("B" + row, record.vatNumber)}${textCell("C" + row, record.timestamp)}${moneyCell("D" + row, totals.net)}${moneyCell("E" + row, totals.vat)}${moneyCell("F" + row, totals.total)}</row>`,
    );
  });
  const parts = {
    "[Content_Types].xml": `${xmlDeclaration}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    "_rels/.rels": `${xmlDeclaration}<Relationships xmlns="${packageRelNs}"><Relationship Id="rId1" Type="${relNs}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${xmlDeclaration}<workbook xmlns="${sheetNs}" xmlns:r="${relNs}"><sheets><sheet name="${rtl ? "الفواتير" : "Invoices"}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `${xmlDeclaration}<Relationships xmlns="${packageRelNs}"><Relationship Id="rId1" Type="${relNs}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${relNs}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `${xmlDeclaration}<styleSheet xmlns="${sheetNs}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    "xl/worksheets/sheet1.xml": `${xmlDeclaration}<worksheet xmlns="${sheetNs}"><sheetViews><sheetView workbookViewId="0" rightToLeft="${rtl ? 1 : 0}"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="1" width="35" customWidth="1"/><col min="2" max="2" width="22" customWidth="1"/><col min="3" max="3" width="32" customWidth="1"/><col min="4" max="6" width="20" customWidth="1"/></cols><sheetData>${rows.join("")}</sheetData><autoFilter ref="A1:F${records.length + 1}"/></worksheet>`,
  };
  return zipParts(parts);
}
