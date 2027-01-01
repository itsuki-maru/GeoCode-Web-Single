import { fileURLToPath, URL } from 'node:url'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { serveMovAsset } from '../template-scripts/src/media/mov-dev'

// Vite の設定項目: https://vitejs.dev/config/
export default defineConfig({
  plugins: [vue(), {
    name: 'mov-dev-assets',
    configureServer(server) {
      server.middlewares.use(serveMovAsset)
    },
  }],
  base: "./",
  server: { fs: { allow: [fileURLToPath(new URL("../", import.meta.url))] } },
  // プロジェクトルートの.envを取得
  envDir: "../../",
  resolve: {
    dedupe: ["@panzoom/panzoom", "htmlparser2", "vue"],
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  }
})
