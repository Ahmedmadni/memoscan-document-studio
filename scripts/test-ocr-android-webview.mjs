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
      const onlineBeforeOcr = navigator.onLine;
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
        document.querySelector("#recognize").click();
        const deadline = Date.now() + 50000;
        const status = document.querySelector("#status");
        while (Date.now() < deadline && !["Done", "Recognition failed", "Cancelled or timed out"].includes(status.textContent)) {
          await new Promise((done) => setTimeout(done, 100));
        }
        results.push({ language, status: status.textContent, text: document.querySelector("#output").textContent });
      }
      return { onlineBeforeOcr, onlineAfterOcr: navigator.onLine, results };
    })()` },
  }));
}).finally(() => socket.close());
assert.equal(result.onlineBeforeOcr, false, "WebView must be offline before OCR: " + JSON.stringify(result));
assert.equal(result.onlineAfterOcr, false, "WebView must stay offline during OCR: " + JSON.stringify(result));
for (const [item, required] of result.results.map((item, i) => [item, [["Invoice", "12345"], ["فاتورة", "ضريبية"], ["Invoice", "فاتورة"]][i]])) {
  assert.equal(item.status, "Done", JSON.stringify(item));
  for (const token of required) assert.ok(item.text.includes(token), JSON.stringify(item));
  console.log(item.language, item.text.trim());
}
console.log("navigator.onLine before/after OCR:", result.onlineBeforeOcr, result.onlineAfterOcr);
