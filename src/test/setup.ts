import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/react";

// Async UI updates here wait on IndexedDB writes; the 1s Testing Library
// default flakes under CI load (camera draft-save status, Dec 2026 runs).
configure({ asyncUtilTimeout: 10000 });

Object.defineProperty(window, "scrollTo", {
  writable: true,
  value: () => {},
});

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
  }),
});
