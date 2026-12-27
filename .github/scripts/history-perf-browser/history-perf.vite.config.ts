import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
export default defineConfig({ plugins:[react()],build:{rollupOptions:{input:"history-perf.html"},outDir:"dist-history-perf"} })
