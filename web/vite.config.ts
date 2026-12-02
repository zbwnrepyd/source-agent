import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const webRoot = fileURLToPath(new URL(".", import.meta.url));
  const contracts = fileURLToPath(new URL("../src/contracts/", import.meta.url));
  const target = loadEnv(mode, webRoot, "SOURCE_").SOURCE_API_ORIGIN || "http://127.0.0.1:3001";
  const proxy = { "/api": { target }, "/healthz": { target } };
  return {
    plugins: [react()],
    server: { host: "127.0.0.1", port: 5173, strictPort: true, proxy, fs: { allow: [webRoot, contracts] } },
    preview: { host: "127.0.0.1", port: 5173, strictPort: true, proxy },
  };
});
