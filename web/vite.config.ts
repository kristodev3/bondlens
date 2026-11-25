import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

// In development the API runs on its own port (npm run dev at the repo root);
// in production Fastify serves the built files and the API from one origin.
export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    proxy: { "/api": { target: process.env.API_URL ?? "http://localhost:3000", changeOrigin: true } },
  },
});
