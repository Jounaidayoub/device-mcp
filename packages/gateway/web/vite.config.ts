import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "device-mcp-installers",
      apply: "build",
      generateBundle() {
        for (const fileName of ["install.sh", "install.ps1"]) {
          const path = resolve(
            import.meta.dirname,
            "../../../scripts",
            fileName
          )
          this.emitFile({ type: "asset", fileName, source: readFileSync(path) })
        }
      },
    },
  ],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
})
