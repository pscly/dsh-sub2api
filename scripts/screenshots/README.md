# 参考截图的生成方法

`assets/screenshots/*.png` 由这里的两个脚本生成，不是手工截图。

## 为什么要这么绕

面板是**客户端插件**，只在 DSH 的设置页里出现。想拍到它，要么驱动 DSH 的界面
（设置页没有可直达的 URL，靠点击进入），要么**直接把组件渲染出来**——后者可重复、可 diff、
不需要人工操作。这里的脚本走的是第二条路，用的正是 DSH 加载客户端模块的那套契约：
`window.__ModuleLoader__.load({ id, factory })`，`factory` 收到宿主的 React。

## 前置

这两个脚本不进 CI，也不在 `package.json` 的依赖里，只在需要重拍截图时临时安装：

```sh
mkdir -p /tmp/shot && cd /tmp/shot
npm install react@18 react-dom@18
npm i -g playwright-core   # 或任意已装 playwright-core 的环境
```

## 步骤

```sh
# 1) 渲染成静态 HTML（React 服务端渲染 + 抽出 STYLES_CSS）
node scripts/screenshots/render.mjs > /tmp/models.html

# 2) 起一个 HTTP 服务：浏览器可能不在本机，file:// 读不到本地路径
python3 -m http.server 8088 --directory /tmp

# 3) 截图。用元素截图而不是页面裁剪——浏览器扩展的悬浮按钮会出现在页面右缘
node scripts/screenshots/capture.mjs
```

把产物复制到 `assets/screenshots/`，`README.md`、`README.en.md` 和 `screenshots.json`
都按文件名引用，不需要改文案。

## 深色截图

`panel-dark.png` 已删除：它是早期版本（诊断区还写着 v0.4.3）的截图，而当时的深色主题变量由宿主
在运行时注入到容器元素上，无法从 `documentElement` 读到，重拍需要先摸清主题的挂载位置。与其发布一张
写着旧版本号的图，不如不放——深色模式本身是工作的，只是这里没有图。

要恢复它：在真实的 DSH 页面里切到深色后截图，或先确认主题变量挂在哪个元素上，再在
`render.mjs` 里补一份深色变量表。

## 注意

- 截图里的账号、余额、模型都是**构造的样例数据**，不是任何真实账号。
- 改过界面之后重跑一次，否则 README 展示的就不是用户看到的样子——这正是 0.16.56 修的问题。
