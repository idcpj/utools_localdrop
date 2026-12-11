# 文件驿站

基于 React、Tailwind CSS 和 Node.js 的 uTools 文件驿站插件（quickBridge）。

## 插件应用介绍

一句话：在 uTools 里运行后，它在你电脑上开一个本地网址。同一 WiFi 下的手机、平板、其他电脑，用浏览器打开这个网址（或扫二维码）就能下载你分享的文件，也能往你电脑上传文件——对方不用装任何软件，也不用经过微信、QQ 或网盘。

- 选中文件、文件夹，或划选一段文字，呼出 uTools 就能分享，不用先复制上传到某个地方。
- 大文件走局域网直传，速度跑满 WiFi，不耗外网流量，也不会被压缩。
- 文件夹不用提前打成 zip，对方在浏览器里像资源管理器一样一层层打开、逐个下载。
- 每个文件都有独立下载直链，复制出来丢给 `wget` 或 `curl` 直接拉，文件名（含中文）不会丢。
- 对方不在同一个 WiFi？一次性在设置里选好自行安装的 cloudflared 程序后，一键开启临时公网通道，用完随手关掉。
- 服务只在 uTools 运行期间存在。停止服务或退出 uTools，网址立刻失效，不留后台。

## 开发

```bash
pnpm install
pnpm dev
```

## 构建

```bash
pnpm build
```

构建完成后，`dist/` 是完整的可安装 uTools 插件目录，直接在 uTools 开发者工具中选择该目录即可安装。目录内包含 `plugin.json`、`index.html`、`site.html`、`logo.png`、`plugin.js`、`preload.js`、`package.json`、`server/` 和构建后的静态资源。

## 验证

```bash
pnpm test
```

测试覆盖分享列表、文本预览、文件夹浏览、文件下载与预览、ZIP 打包、路径穿越防护和上传保存。

## 使用约定

- 文件与目录分享引用原始路径，不复制源文件。
- 从文件或文件夹触发 uTools 分享时，插件会直接添加分享项；选中文本后触发“分享选中文本”同样直接加入列表；服务未运行时会自动启动。
- 站点端支持文件夹打包下载 ZIP 与图片内联预览；从 uTools 发送图片（触发“分享图片”）也会直接进入分享列表。
- 文本分享不存磁盘、以列表项形式存在；管理端与访客站点的列表中均展示内容前 120 字预览（折叠换行），点击进入可查看全文并一键复制。
- 分享列表中，文件复制的是下载 API 直链，链接末尾携带 URL 编码的原文件名，直接交给 `wget`/`curl` 下载即可还原原始文件名（含中文）；目录复制的是站点目录地址。每个项目都有二维码，文件二维码也直接指向下载直链。
- 右上角显示服务状态，手动启停、网络和上传集中在“设置”中。
- 网页上传默认关闭，开启后保存到插件数据目录的 `uploads/`。
- 服务仅在 uTools 运行期间提供，停止服务或退出 uTools 后局域网访问会中断。
- 公网临时分享使用 Cloudflare Quick Tunnel，无任何访问控制，在设置中手动开启、用完即关；若同时开启了上传与公网隧道，任何拿到该临时地址的人都可以向你的设备写入文件，请自行判断风险。停止本地服务或退出 uTools 时，隧道会自动关闭。
- 出于安全合规要求，插件不附带也不会自动下载 cloudflared 程序：请自行从 Cloudflare 官方（github.com/cloudflare/cloudflared/releases）下载与系统对应的 cloudflared 并解压，在「设置 → 公网隧道」中选择该可执行文件后才能开启公网隧道。macOS 首次运行需在「系统设置 → 隐私与安全性」中允许其打开。

## 插件市场发布与管理

发布 uTools 插件市场所需的版本说明、应用介绍、8 张宣传截图规划与自检清单，请参阅 [docs/ 目录说明](./docs/README.md)：

- [版本更新说明 (Release Notes)](./docs/release-notes.md)
- [插件应用介绍文案 (App Description)](./docs/app-description.md)
- [8 张应用截图规划与规范 (Screenshots Guide)](./docs/screenshots-guide.md)
- [发布与审核自检清单 (Publish Checklist)](./docs/publish-checklist.md)

