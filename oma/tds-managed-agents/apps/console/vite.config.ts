import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import fs from "node:fs";
import path from "node:path";

const API_TARGET = process.env.VITE_API_TARGET || "http://localhost:8787";
const STATIC_GUIDES = [
  {
    route: "/user-guide.html",
    fileName: "user-guide.html",
    path: path.resolve(__dirname, "../../docs/on-prem-oma-user-guide.html"),
  },
  {
    route: "/sdk-reference.html",
    fileName: "sdk-reference.html",
    path: path.resolve(__dirname, "../../docs/on-prem-oma-sdk-reference.html"),
  },
];

function staticGuidesPlugin() {
  return {
    name: "oma-static-guides",
    configureServer(server: { middlewares: { use: Function } }) {
      for (const guide of STATIC_GUIDES) {
        server.middlewares.use(guide.route, (_req: unknown, res: {
          statusCode: number;
          setHeader: (name: string, value: string) => void;
          end: (body: string) => void;
        }, next: () => void) => {
          if (!fs.existsSync(guide.path)) {
            next();
            return;
          }
          res.statusCode = 200;
          res.setHeader("content-type", "text/html; charset=utf-8");
          res.end(fs.readFileSync(guide.path, "utf8"));
        });
      }
    },
    generateBundle() {
      for (const guide of STATIC_GUIDES) {
        this.emitFile({
          type: "asset",
          fileName: guide.fileName,
          source: fs.readFileSync(guide.path, "utf8"),
        });
      }
    },
  };
}

// Shared proxy config. cookieDomainRewrite makes Set-Cookie headers from
// any non-localhost API target (staging / prod) land on localhost so
// browser-side auth works through the dev proxy.
const proxyOpts = {
  target: API_TARGET,
  changeOrigin: true,
  secure: true,
  cookieDomainRewrite: "localhost",
};

export default defineConfig({
  plugins: [react(), tailwindcss(), staticGuidesPlugin()],
  resolve: {
    alias: {
      "@/registry/default/ui": path.resolve(__dirname, "./src/components/ui"),
      "@/registry/default/blocks": path.resolve(__dirname, "./src/components/blocks"),
      "@/registry/default/hooks": path.resolve(__dirname, "./src/hooks"),
      "@/registry/default/lib": path.resolve(__dirname, "./src/lib"),
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  server: {
    proxy: {
      "/v1": proxyOpts,
      "/auth": proxyOpts,
      "/auth-info": proxyOpts,
      "/health": proxyOpts,
      "/linear": proxyOpts,
      "/linear-setup": proxyOpts,
      "/github": proxyOpts,
      "/github-setup": proxyOpts,
    },
  },
});
