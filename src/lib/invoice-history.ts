import type { ZatcaInvoiceData } from "./zatca";

/** Normalize user input only; never change the stored or exported invoice fields. */
function normalizeSearch(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}|\u0640/gu, "")
    .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) % 16))
    .toLowerCase();
}

export function filterInvoices<T extends ZatcaInvoiceData>(
  records: T[],
  query: string,
  from = "",
  to = "",
): T[] {
  const terms = normalizeSearch(query).trim().split(/\s+/).filter(Boolean);
  return records.filter((record) => {
    const date = record.timestamp.slice(0, 10);
    if ((from && date < from) || (to && date > to)) return false;
    const fields = [record.sellerName, record.vatNumber, record.timestamp].map(normalizeSearch);
    return terms.every((term) => fields.some((field) => field.includes(term)));
  });
}

function cents(value: string): bigint {
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(value)) throw new Error("INVALID_AMOUNT");
  const [whole, fraction = ""] = value.replace(/^-/, "").split(".");
  const amount = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  return value.startsWith("-") ? -amount : amount;
}

function decimal(value: bigint): string {
  const absolute = value < 0n ? -value : value;
  return `${value < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

export function invoiceTotals(records: ZatcaInvoiceData[]) {
  let total = 0n;
  let vat = 0n;
  for (const record of records) {
    total += cents(record.totalWithVat);
    vat += cents(record.vatAmount);
  }
  return {
    count: records.length,
    net: decimal(total - vat),
    vat: decimal(vat),
    total: decimal(total),
  };
}

/** Matching QR fields suggest a duplicate, but do not prove invoice identity. */
export function possibleDuplicate(records: ZatcaInvoiceData[], candidate: ZatcaInvoiceData) {
  return records.some(
    (record) =>
      record.vatNumber === candidate.vatNumber &&
      Date.parse(record.timestamp) === Date.parse(candidate.timestamp) &&
      cents(record.totalWithVat) === cents(candidate.totalWithVat) &&
      cents(record.vatAmount) === cents(candidate.vatAmount),
  );
}

export function invoiceCsv(records: ZatcaInvoiceData[], headers: string[]): string {
  const cell = (value: string) => {
    const probe = value.normalize("NFKC").replace(/\p{Cf}/gu, "");
    const unsafe = /^\s*[=+\-@]/.test(probe) || /^[\t\r\n]/.test(probe);
    const safe = unsafe ? "'" + value : value;
    return '"' + safe.replace(/"/g, '""') + '"';
  };
  const rows = records.map((record) => {
    const totals = invoiceTotals([record]);
    return [
      cell(record.sellerName),
      cell("'" + record.vatNumber),
      cell(record.timestamp),
      totals.net,
      totals.vat,
      totals.total,
    ].join(",");
  });
  return "\uFEFF" + [headers.map(cell).join(","), ...rows].join("\r\n");
}
