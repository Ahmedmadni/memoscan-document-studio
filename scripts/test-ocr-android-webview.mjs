import assert from "node:assert/strict";
const origin = "http://127.0.0.1:9222";
const targets = await (await fetch(origin + "/json")).json();
const page = targets.find((t) => t.type === "page" && t.url.startsWith("https://localhost"));
assert.ok(page, "Capacitor WebView was not available");
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});
const result = await new Promise((resolve, reject) => {
  socket.addEventListener("message", (event) => {
    const data = JSON.parse(event.data);
    if (data.id !== 1) return;
    if (data.error || data.result?.exceptionDetails) reject(new Error(JSON.stringify(data)));
    else resolve(data.result.result.value);
  });
  socket.send(
    JSON.stringify({
      id: 1,
      method: "Runtime.evaluate",
      params: {
        awaitPromise: true,
        returnByValue: true,
        expression: `(async () => {
      // navigator.onLine is unreliable in the emulator WebView: it stayed
      // true while Android had zero connected networks, no default network,
      // airplane mode on and telephony powered off. Log it for diagnosis
      // only, and prove offline with a real external fetch that must be
      // rejected before and after OCR. The shell script's strict Android
      // checks (zero CONNECTED networks, no default network, airplane,
      // telephony off, before/during/after OCR) remain the primary gate.
      const probeNetwork = async () => {
        try {
          await fetch("https://example.com/waraqah-offline-probe?" + Date.now(), {
            mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(5000),
          });
          return { reachable: true };
        } catch (error) {
          return { reachable: false, error: String((error && error.name) || error) };
        }
      };
      // The DevTools target appears before the page finishes loading, so
      // the first click could land before the module script attached the
      // recognize handler: that left eng with empty status/text after the
      // full wait, while ara and ara+eng then succeeded. Wait until the
      // page (deferred Tesseract + module handler) is fully loaded.
      const readyDeadline = Date.now() + 30000;
      while (Date.now() < readyDeadline &&
             !(document.readyState === "complete" && window.Tesseract &&
               document.querySelector("#recognize"))) {
        await new Promise((done) => setTimeout(done, 100));
      }
      if (document.readyState !== "complete" || !window.Tesseract) {
        throw new Error("OCR preview page did not finish loading: readyState=" +
          document.readyState + ", tesseract=" + Boolean(window.Tesseract));
      }
      const onlineBeforeOcr = navigator.onLine;
      const networkBeforeOcr = await probeNetwork();
      const results = [];
      // Synthetic image sizing matters for the Arabic model: a single
      // short Arabic line at bold 88px came back garbled (فاتورة split
      // into fragments) and a lone Arabic word next to English was
      // dropped entirely, while the full phrase at 150px with a second
      // Arabic line reads back exactly. Keep the Arabic phrase whole,
      // large, and never alone on the page; the assertions below still
      // require the real Arabic words, not just a Done status.
      const arabicFont = '150px "Noto Naskh Arabic", sans-serif';
      for (const [language, lines] of [
        ["eng", [{ text: "Invoice 12345", font: "bold 150px sans-serif" }]],
        ["ara", [
          { text: "فاتورة ضريبية", font: arabicFont },
          { text: "رقم الفاتورة", font: arabicFont },
        ]],
        ["ara+eng", [
          { text: "Invoice 12345", font: "bold 140px sans-serif" },
          { text: "فاتورة ضريبية", font: arabicFont },
        ]],
      ]) {
        const canvas = document.createElement("canvas");
        canvas.width = 2000; canvas.height = 1000;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, 2000, 1000);
        ctx.fillStyle = "#000"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        lines.forEach((line, i) => {
          ctx.font = line.font;
          ctx.fillText(line.text, 1000, lines.length === 1 ? 500 : 320 + i * 360);
        });
        const blob = await new Promise((done) => canvas.toBlob(done));
        const files = new DataTransfer();
        files.items.add(new File([blob], "synthetic.png", { type: "image/png" }));
        document.querySelector("#image").files = files.files;
        document.querySelector("#language").value = language;
        document.querySelector("#status").textContent = "";
        document.querySelector("#output").textContent = "";
        document.querySelector("#recognize").click();
        const deadline = Date.now() + 50000;
        const status = document.querySelector("#status");
        while (Date.now() < deadline && !["Done", "Recognition failed", "Cancelled or timed out"].includes(status.textContent)) {
          await new Promise((done) => setTimeout(done, 100));
        }
        results.push({ language, status: status.textContent, text: document.querySelector("#output").textContent });
      }
      const networkAfterOcr = await probeNetwork();
      return { onlineBeforeOcr, onlineAfterOcr: navigator.onLine,
               networkBeforeOcr, networkAfterOcr, results };
    })()`,
      },
    }),
  );
})
  .finally(() => socket.close())
  .catch((error) => {
    console.log(
      "::error::OCR WebView evaluation failed: " + String((error && error.message) || error),
    );
    throw error;
  });
console.log("OCR test result:", JSON.stringify(result));
try {
  assert.equal(
    result.networkBeforeOcr.reachable,
    false,
    "External fetch must be rejected before OCR: " + JSON.stringify(result),
  );
  assert.equal(
    result.networkAfterOcr.reachable,
    false,
    "External fetch must stay rejected after OCR: " + JSON.stringify(result),
  );
  // Tolerate only OCR surface noise in Arabic: diacritics/tanwin, tatweel,
  // and stray spacing (including a word split by a space). The required
  // tokens themselves are unchanged real words from the image, so garbled
  // or missing Arabic still fails.
  const normalize = (value) =>
    value
      .normalize("NFKC")
      .replace(/[ً-ٰٟـ]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const containsToken = (text, token) => {
    const normalized = normalize(text);
    return normalized.includes(token) || normalized.replace(/ /g, "").includes(token);
  };
  for (const [item, required] of result.results.map((item, i) => [
    item,
    [
      ["Invoice", "12345"],
      ["فاتورة", "ضريبية"],
      ["Invoice", "فاتورة"],
    ][i],
  ])) {
    assert.equal(item.status, "Done", JSON.stringify(item));
    for (const token of required) assert.ok(containsToken(item.text, token), JSON.stringify(item));
    console.log(item.language, item.text.trim());
  }
  // Test this specific clean synthetic image more strictly than the general
  // token gates above: both phrases, the invoice number and no extra words.
  const mixed = result.results.find(({ language }) => language === "ara+eng");
  assert.ok(mixed, "Missing mixed-language OCR result");
  assert.equal(
    normalize(mixed.text.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")),
    "Invoice 12345 فاتورة ضريبية",
    "Unexpected missing or extra text in the mixed-language synthetic invoice",
  );
  console.log(
    "navigator.onLine before/after OCR (diagnostic only):",
    result.onlineBeforeOcr,
    result.onlineAfterOcr,
  );
  console.log(
    "external fetch before/after OCR:",
    JSON.stringify(result.networkBeforeOcr),
    JSON.stringify(result.networkAfterOcr),
  );
} catch (error) {
  console.log("::error::OCR test assertion failed: " + String((error && error.message) || error));
  throw error;
}
