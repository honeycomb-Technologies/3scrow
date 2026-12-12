import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

export default defineConfig(({ mode }) => ({
  ...(mode === "hosted" && {
    envDir: false,
    envPrefix: [],
    define: {
      "import.meta.env.VITE_CARDANO_PROVIDER": JSON.stringify("demeter"),
      "import.meta.env.VITE_DEMETER_API_KEY": JSON.stringify("/api/preprod"),
    },
  }),
  plugins: [
    react(),
    tailwindcss(),
    nodePolyfills({
      include: ["buffer", "crypto", "events", "process", "stream", "util"],
      globals: {
        Buffer: true,
        global: true,
        process: true,
      },
    }),
  ],
  resolve: {
    dedupe: [
      "@meshsdk/core",
      "@meshsdk/core-cst",
      "@meshsdk/common",
      "@meshsdk/provider",
      "@meshsdk/transaction",
      "@meshsdk/wallet",
      "@contracts-library/meshjs",
      "3scrow-midnight",
    ],
  },
  server: {
    port: 5173,
    host: "127.0.0.1",
    proxy: {
      "/api/koios/": {
        target: "https://preprod.koios.rest",
        changeOrigin: true,
        rewrite: path => path.replace(/^\/api\/koios\//, "/api/v1/"),
        configure(proxy) {
          proxy.on("proxyReq", request => {
            for (const name of ["cookie", "authorization", "origin", "referer"]) request.removeHeader(name);
          });
        },
      },
    },
  },
  preview: {
    port: 4173,
    host: "127.0.0.1",
  },
  build: {
    outDir: mode === "hosted" ? "dist-cf" : "dist",
    target: "es2022",
    sourcemap: false,
  },
}));
