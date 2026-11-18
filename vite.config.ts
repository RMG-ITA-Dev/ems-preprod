// Build version: 2025-12-13v2 - Force rebuild for CarteraTab import fix
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(path.resolve(__dirname, "package.json"), "utf-8")) as {
  version: string;
};

function siteUrlInHtml(siteUrl: string): Plugin {
  return {
    name: "ems-site-url",
    transformIndexHtml: (html) => html.replaceAll("__SITE_URL__", siteUrl),
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), "");

  const siteUrl = (env.SITE_URL ?? "").trim().replace(/\/+$/, "");
  if (command === "build" && !siteUrl) {
    console.warn("[vite] SITE_URL no está definida: og:image y twitter:image quedan relativas.");
  }

  const allowedHosts = [
    siteUrl ? new URL(siteUrl).host : "",
    env.RAILWAY_PUBLIC_DOMAIN ?? "",
  ].filter(Boolean);

  return {
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    server: {
      host: "::",
      port: 8080,
    },
    preview: {
      allowedHosts,
    },
    plugins: [react(), tailwindcss(), siteUrlInHtml(siteUrl)],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
      dedupe: ["react", "react-dom"],
    },
    optimizeDeps: {
      include: [
        // Date/Time - large with locale sub-modules
        'date-fns',
        'date-fns/locale',
        // Visualization - large bundle
        'recharts',
        // i18n - large with dynamic imports
        'i18next',
        'react-i18next',
        // Radix UI - critical/high-usage components
        '@radix-ui/react-dialog',
        '@radix-ui/react-select',
        '@radix-ui/react-popover',
        '@radix-ui/react-tooltip',
        '@radix-ui/react-slot',
        '@radix-ui/react-tabs',
      ],
    },
  };
});
