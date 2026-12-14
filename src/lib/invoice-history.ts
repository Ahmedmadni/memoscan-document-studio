import type { ZatcaInvoiceData } from "./zatca";

export function filterInvoices<T extends ZatcaInvoiceData>(
  records: T[],
  query: string,
  from = "",
  to = "",
): T[] {
  const needle = query.trim().toLowerCase();
  return records.filter((record) => {
    const date = record.timestamp.slice(0, 10);
    return (
      (!from || date >= from) &&
      (!to || date <= to) &&
      [record.sellerName, record.vatNumber, record.timestamp].some((value) =>
        value.toLowerCase().includes(needle),
      )
    );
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
