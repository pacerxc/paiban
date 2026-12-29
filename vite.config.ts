import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import legacy from '@vitejs/plugin-legacy'

// 抬头版本号的唯一来源：package.json 的 version
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

// base 使用相对路径，方便部署到 GitHub Pages 的任意子路径
export default defineConfig({
  base: './',
  // 注入到前端：抬头「纺织厂排班表」后面那个空心小字
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [
    react(),
    /**
     * 32 位 Win7 的 Google Chrome 最高只到 49（2016 年那版）：
     * - 不支持 <script type="module">，也不支持 ES2020 语法（?. / ?? / async）
     * - 直接跑 ES2020 产物会整包语法报错 → 页面全白
     *
     * legacy 插件额外产出一份「ES5 + SystemJS」的 nomodule 兜底包：
     * 老浏览器自动走它，新浏览器照旧走 module 包，功能完全一样。
     */
    legacy({
      targets: ['chrome >= 49'],
      additionalLegacyPolyfills: ['regenerator-runtime/runtime'],
    }),
  ],
})
