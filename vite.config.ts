import { defineConfig } from "vite";

// Build identifier injected into the service worker so every fresh build
// gets its own cache name (purges old caches on activate).
const buildId = Date.now().toString(36);

export default defineConfig({
  plugins: [],
  define: {
    __SW_CACHE__: JSON.stringify(buildId),
  },
  build: {
    target: "es2023",
    rollupOptions: {
      input: {
        main: "index.html",
        sw: "src/sw.ts",
      },
      output: {
        // The service worker must be at /sw.js with a stable name (no hash)
        // so navigator.serviceWorker.register('/sw.js') resolves the same
        // file across deploys. All other entries keep content-hash naming.
        entryFileNames: ({ name }) => (name === "sw" ? "sw.js" : "assets/[name]-[hash].js"),
      },
    },
  },
});
