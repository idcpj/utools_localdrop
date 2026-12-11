# 文件驿站

基于 React、Tailwind CSS 和 Node.js 的 uTools 文件驿站插件（quickBridge）。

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
- 首次启动公网隧道需要联网下载平台对应的 cloudflared 二进制到插件数据目录 `quickbridge/bin/`。已内置国内高速镜像源加速下载与实时进度展示；若网络受限亦支持手动离线放置。

## 插件市场发布与管理

发布 uTools 插件市场所需的版本说明、应用介绍、8 张宣传截图规划与自检清单，请参阅 [docs/ 目录说明](./docs/README.md)：

- [版本更新说明 (Release Notes)](./docs/release-notes.md)
- [插件应用介绍文案 (App Description)](./docs/app-description.md)
- [8 张应用截图规划与规范 (Screenshots Guide)](./docs/screenshots-guide.md)
- [发布与审核自检清单 (Publish Checklist)](./docs/publish-checklist.md)

