import { useEffect, useState } from "react";
import { InvoiceQrReader } from "@/components/InvoiceQrReader";
import { listInvoices, saveInvoice, type InvoiceRecord } from "@/lib/db";
import { filterInvoices, invoiceTotals, invoiceCsv, possibleDuplicate } from "@/lib/invoice-history";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";

export function InvoiceHistory() {
  const { t } = useI18n();
  const [records, setRecords] = useState<InvoiceRecord[]>([]);
  const [query, setQuery] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    void listInvoices()
      .then((items) => {
        if (active) setRecords(items);
      })
      .catch(() => {
        if (active) setFailed(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  const visible = filterInvoices(records, query, from, to);
  const totals = invoiceTotals(visible);
  return (
    <>
      <InvoiceQrReader
        saveLabel="invoiceSaveHistory"
        onSave={async (invoice) => {
          const existing = await listInvoices();
          if (possibleDuplicate(existing, invoice) && !window.confirm(t("invoiceDuplicate"))) {
            throw new Error("DUPLICATE_CANCELLED");
          }
          const record = await saveInvoice(invoice);
          setRecords([record, ...existing]);
          setFailed(false);
        }}
      />
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <h2 className="font-semibold">{t("invoiceHistory")}</h2>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={t("invoiceSearch")}
          placeholder={t("invoiceSearch")}
          className="w-full rounded-md border bg-background px-3 py-2 text-sm"
        />
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="grid gap-1 text-sm">
            {t("invoiceFrom")}
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm">
            {t("invoiceTo")}
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
        <Button
          variant="outline"
          disabled={loading || failed || !visible.length}
          onClick={() => {
            const csv = invoiceCsv(visible, [
              t("invoiceSeller"),
              t("invoiceVatNumber"),
              t("invoiceTimestamp"),
              t("invoiceNet"),
              t("invoiceVatAmount"),
              t("invoiceTotal"),
            ]);
            const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
            const link = document.createElement("a");
            link.href = url;
            link.download = "invoices.csv";
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}
        >
          {t("invoiceExportCsv")}
        </Button>
        {failed && <p role="alert">{t("errGeneric")}</p>}
        {!loading && !failed && (
          <div className="grid gap-2 rounded-lg border p-3 text-sm">
            <p>{t("invoiceHistory")}: {totals.count}</p>
            <p>{t("invoiceNet")}: <bdi>{totals.net} SAR</bdi></p>
            <p>{t("invoiceVatAmount")}: <bdi>{totals.vat} SAR</bdi></p>
            <p>{t("invoiceTotal")}: <bdi>{totals.total} SAR</bdi></p>
          </div>
        )}
        {!loading && !failed && !visible.length && <p>{t("invoiceHistoryEmpty")}</p>}
        {visible.map((item) => (
          <article key={item.id} className="space-y-1 rounded-lg border p-3 text-sm">
            <h3 className="break-words font-medium">{item.sellerName}</h3>
            <p dir="ltr">{item.vatNumber}</p>
            <p dir="ltr">{item.timestamp}</p>
            <p>{t("invoiceTotal")}: <bdi>{item.totalWithVat} SAR</bdi></p>
            <p>{t("invoiceVatAmount")}: <bdi>{item.vatAmount} SAR</bdi></p>
          </article>
        ))}
      </section>
    </>
  );
}
