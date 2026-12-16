# 本地组件预览

这个工具用于检查组件静态渲染。它只用合成数据、本地 HTML 和独立的无头 Chrome，不连接个人浏览器、DSH 服务或支付站。它不会验证交互，也不会覆盖仓库截图。

在仓库根目录执行，先安装 Chrome，或把 `QA_CHROME` 指向 Chromium 的可执行文件。

```sh
preview=$(mktemp -d)
export DSH_SCREENSHOT_DEPS="$preview"
npm install --prefix "$preview" --no-audit --ignore-scripts react@18 react-dom@18 playwright-core@1.66.0
node scripts/screenshots/render.mjs "$preview"
node scripts/screenshots/capture.mjs "$preview"
```

打开该临时目录中的 `models-new.png` 和 `panel-new.png`。正式发布截图应在隔离的真实 DSH 面板上使用模拟站点拍摄，检查主题、凭据掩码、示例域名和版本号，再更新 `assets/screenshots` 与 `screenshots.json`。不要使用个人账号拍摄。
