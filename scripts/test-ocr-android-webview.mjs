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
  socket.send(JSON.stringify({
    id: 1,
    method: "Runtime.evaluate",
    params: { awaitPromise: true, returnByValue: true, expression: `(async () => {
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
      for (const [language, lines] of [
        ["eng", ["Invoice 12345"]],
        ["ara", ["فاتورة ضريبية"]],
        ["ara+eng", ["Invoice 12345", "فاتورة"]],
      ]) {
        const canvas = document.createElement("canvas");
        canvas.width = 1100; canvas.height = 480;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff"; ctx.fillRect(0,0,1100,480);
        ctx.fillStyle = "#000"; ctx.textAlign = "center"; ctx.font = "bold 88px sans-serif";
        lines.forEach((line, i) => ctx.fillText(line, 550, 170 + i * 145));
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
    })()` },
  }));
}).finally(() => socket.close()).catch((error) => {
  console.log("::error::OCR WebView evaluation failed: " + String((error && error.message) || error));
  throw error;
});
console.log("OCR test result:", JSON.stringify(result));
try {
assert.equal(result.networkBeforeOcr.reachable, false,
  "External fetch must be rejected before OCR: " + JSON.stringify(result));
assert.equal(result.networkAfterOcr.reachable, false,
  "External fetch must stay rejected after OCR: " + JSON.stringify(result));
for (const [item, required] of result.results.map((item, i) => [item, [["Invoice", "12345"], ["فاتورة", "ضريبية"], ["Invoice", "فاتورة"]][i]])) {
  assert.equal(item.status, "Done", JSON.stringify(item));
  for (const token of required) assert.ok(item.text.includes(token), JSON.stringify(item));
  console.log(item.language, item.text.trim());
}
console.log("navigator.onLine before/after OCR (diagnostic only):",
  result.onlineBeforeOcr, result.onlineAfterOcr);
console.log("external fetch before/after OCR:", JSON.stringify(result.networkBeforeOcr),
  JSON.stringify(result.networkAfterOcr));
} catch (error) {
  console.log("::error::OCR test assertion failed: " + String((error && error.message) || error));
  throw error;
}
