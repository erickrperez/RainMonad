import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Separate vitest config — the main vite.config.ts includes @cloudflare/vite-plugin
// which rejects resolve.external in Worker environments, and vitest inherits that
// config. This file omits the Cloudflare plugin so vitest can run Node-side tests.
export default defineConfig({
  plugins: [tailwindcss(), react()],
});
