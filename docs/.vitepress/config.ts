/**
 * The documentation site.
 *
 * Built locally with `corepack pnpm docs:build` (output goes to
 * `docs/.vitepress/dist`, which is git-ignored). The pages are the
 * repository's own `docs/*.md` files — nothing is rewritten here, so a
 * document is the same file the code and the people read.
 *
 * The repository pins esbuild 0.28.2, while VitePress ships Vite 5, whose
 * default browser target makes that esbuild version fail while lowering
 * destructuring. The site is built locally for a modern browser, so the
 * target is raised instead.
 */
import { defineConfig } from "vitepress";

export default defineConfig({
  lang: "zh-CN",
  title: "Mirrai",
  description: "不在身边的时候，TA 还在这里——上传聊天记录，重建 TA 的数字分身。",

  vite: {
    build: { target: "es2022" },
    optimizeDeps: { esbuildOptions: { target: "es2022" } },
  },

  /**
   * Dead links stay checked. The only exception is the release notes that
   * link to `http://localhost:3000` (a local install address, not a page
   * of this site). Links to repository files outside `docs/` are written
   * as code, not as links, so the site has none of those.
   */
  ignoreDeadLinks: [/^https?:\/\/localhost/],

  themeConfig: {
    nav: [
      { text: "产品概念", link: "/product-concept" },
      { text: "创作手记", link: "/creation-story" },
      { text: "功能文档", link: "/local-adapter" },
      { text: "API", link: "/api" },
      { text: "命令行", link: "/cli" },
      { text: "MCP", link: "/mcp" },
      { text: "出站清单", link: "/egress" },
      { text: "发布说明", link: "/releases/v1.4.0-draft" },
    ],
    sidebar: [
      {
        text: "产品",
        items: [
          { text: "产品概念", link: "/product-concept" },
          { text: "创作手记", link: "/creation-story" },
          { text: "手机原生外壳与推送", link: "/native-shells" },
          { text: "本地适配器（可选）", link: "/local-adapter" },
        ],
      },
      {
        text: "接口与集成",
        items: [
          { text: "OpenAI 兼容端点", link: "/api" },
          { text: "命令行", link: "/cli" },
          { text: "MCP 服务", link: "/mcp" },
          { text: "QQ 官方机器人通道", link: "/qq-bot" },
          { text: "本机插件", link: "/plugins" },
        ],
      },
      {
        text: "运维与安全",
        items: [
          { text: "完整备份与还原", link: "/backup" },
          { text: "出站清单", link: "/egress" },
          { text: "数据库静态加密", link: "/encryption" },
          { text: "macOS 安装包构建", link: "/macos-build-guide" },
          { text: "Windows 安装包构建", link: "/windows-build-guide" },
        ],
      },
      {
        text: "发布说明",
        items: [
          { text: "v1.4.0（当前）", link: "/releases/v1.4.0-draft" },
          { text: "v1.4.0 还没完成的部分", link: "/releases/undone-v1.4.0" },
          { text: "v1.3.0", link: "/releases/v1.3.0" },
          { text: "v1.2.0", link: "/releases/v1.2.0" },
          { text: "v1.1.0", link: "/releases/v1.1.0" },
        ],
      },
    ],
  },
});
