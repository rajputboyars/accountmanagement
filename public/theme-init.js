// Applies the saved theme before first paint so dark mode never flashes light. Light is the default.
// A file, not an inline script, so the page needs no inline script for it (Content Security Policy).
// The storage key must equal THEME_STORAGE_KEY in src/lib/theme.ts (tests/unit/csp.test.ts checks it).
try { if (localStorage.getItem("nexora-theme") === "dark") document.documentElement.classList.add("dark"); } catch {}
