import { defineConfig } from "vitest/config"

export default defineConfig({
  test: { include: [".github/native-546-transcript/frontend-control.test.tsx"], watch: false },
})
