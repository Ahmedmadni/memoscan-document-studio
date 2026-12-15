import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import {
  createDoc,
  deleteInvoice,
  getDoc,
  listInvoices,
  saveInvoice,
  restoreInvoices,
} from "../lib/db";

describe("invoice history", () => {
  it("stores independent invoices and preserves documents when deleting invoices", async () => {
    const doc = await createDoc("Existing document");
    const data = {
      sellerName: "Supplier",
      vatNumber: "300000000000003",
      timestamp: "2026-12-14T00:00:00Z",
      totalWithVat: "115.00",
      vatAmount: "15.00",
    };
    const first = await saveInvoice(data);
    const second = await saveInvoice(data);
    expect(first.id).not.toBe(second.id);
    expect(await listInvoices()).toHaveLength(2);
    await deleteInvoice(first.id);
    expect(await listInvoices()).toEqual([second]);
    expect(await getDoc(doc.id)).toEqual(doc);
    expect(await restoreInvoices([first, second])).toBe(1);
    expect(await restoreInvoices([first, second])).toBe(0);
    expect(await listInvoices()).toHaveLength(2);
    await deleteInvoice(first.id);
    await deleteInvoice(second.id);
  });
});
