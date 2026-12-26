// Synthetic input boundary: no OCR model, production document, network, or holdout.
import { createRoot } from "react-dom/client";
import { PageOcrReview } from "../src/components/PageOcrReview";
import { I18nProvider } from "../src/lib/i18n";
import "../src/styles.css";

function image(label: string) {
  return new Blob(
    [
      `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="90"><rect width="320" height="90" fill="white"/><text x="15" y="45" fill="black">${label}</text></svg>`,
    ],
    { type: "image/svg+xml" },
  );
}
const corrected = image("SYNTHETIC CORRECTED");
const original = image("SYNTHETIC ORIGINAL");
localStorage.setItem("waraqah.lang", "en");
createRoot(document.getElementById("root")!).render(
  <I18nProvider>
    <PageOcrReview
      image={corrected}
      originalImage={original}
      onClose={() => {}}
      recognize={async (source) => ({
        text: source === corrected ? "UNVERIFIED TOTAL 999.99" : "ORIGINAL TOTAL ٢٤٫٧٥",
        confidence: 99,
      })}
    />
  </I18nProvider>,
);
