const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const { QuickBridge } = require('./server/core.cjs')

const utoolsApi = window.utools
const dataRoot = utoolsApi?.getPath?.('userData') || path.join(os.homedir(), '.quickbridge')
const drop = new QuickBridge({ dataDir: path.join(dataRoot, 'quickbridge'), siteDir: path.join(__dirname, 'dist') })
let pending = null
const listeners = new Set()
let fileShareQueue = Promise.resolve()

function notify() { for (const listener of listeners) listener(pending) }
function filePaths(payload) {
  const entries = Array.isArray(payload) ? payload : payload ? [payload] : []
  return entries.map(x => typeof x === 'string' ? x : x.path || x.filePath).filter(Boolean)
}

utoolsApi?.onPluginEnter?.(({ code, type, payload }) => {
  if (type === 'files') {
    const paths = filePaths(payload)
    pending = { type: 'files', paths, status: 'processing' }
    notify()
    fileShareQueue = fileShareQueue.catch(() => {}).then(async () => {
      if (!paths.length) throw new Error('没有收到可分享的文件路径')
      const autoStarted = !drop.server
      if (autoStarted) await drop.start()
      const added = await drop.addPaths(paths)
      pending = { type: 'files', paths, added, autoStarted, status: 'done' }
      notify()
    }).catch(error => {
      pending = { type: 'files', paths, status: 'error', error: error.message || '自动分享失败' }
      notify()
    })
  }
  else if (code === 'share-text' || type === 'over') {
    const text = typeof payload === 'string' ? payload : payload?.text || ''
    pending = { type: 'text', status: 'processing' }
    notify()
    fileShareQueue = fileShareQueue.catch(() => {}).then(async () => {
      if (!text.trim()) throw new Error('没有收到可分享的文本内容')
      const autoStarted = !drop.server
      if (autoStarted) await drop.start()
      const item = await drop.createText(null, text)
      pending = { type: 'text', status: 'done', autoStarted, name: item.name }
      notify()
    }).catch(error => {
      pending = { type: 'text', status: 'error', error: error.message || '文本分享失败' }
      notify()
    })
  }
  else {
    pending = null
    notify()
  }
})

utoolsApi?.onPluginOut?.(() => {
  drop.stop().catch(() => {})
})

window.quickBridge = {
  snapshot: () => drop.snapshot(),
  start: () => drop.start(),
  stop: () => drop.stop(),
  updateSettings: patch => drop.updateSettings(patch),
  addPaths: paths => drop.addPaths(paths),
  remove: async id => { await drop.remove(id); return drop.snapshot() },
  clear: async () => { await drop.clear(); return drop.snapshot() },
  listUploads: () => drop.listUploads(),
  deleteUpload: name => drop.deleteUpload(name),
  openUploadsDir: () => {
    fs.mkdirSync(drop.uploadsDir, { recursive: true })
    if (utoolsApi?.shellShowItemInFolder) utoolsApi.shellShowItemInFolder(drop.uploadsDir)
    else if (utoolsApi?.shellOpenExternal) utoolsApi.shellOpenExternal(`file:///${drop.uploadsDir.replace(/\\/g, '/')}`)
  },
  pending: () => pending,
  consumePending: () => { pending = null; notify() },
  onPending: callback => { listeners.add(callback); return () => listeners.delete(callback) },
  copy: value => utoolsApi?.copyText?.(value),
  openUrl: value => utoolsApi?.shellOpenExternal ? utoolsApi.shellOpenExternal(value) : window.open(value, '_blank'),
  startTunnel: () => drop.startTunnel(),
  stopTunnel: () => drop.stopTunnel(),
  // 由用户通过系统文件对话框自行选择已安装的 cloudflared 可执行文件；
  // 插件本身绝不下载外部二进制。
  pickTunnelBinary: () => {
    if (typeof utoolsApi?.showOpenDialog !== 'function') return drop.snapshot()
    const isWin = process.platform === 'win32'
    const picked = utoolsApi.showOpenDialog({
      title: '选择 cloudflared 可执行文件',
      filters: isWin
        ? [{ name: 'cloudflared 程序', extensions: ['exe'] }]
        : [{ name: '可执行文件', extensions: ['*'] }],
    })
    if (Array.isArray(picked) && picked[0]) return drop.updateSettings({ tunnelBinary: picked[0] })
    return drop.snapshot()
  },
  clearTunnelBinary: () => drop.updateSettings({ tunnelBinary: null }),
}

if (drop.state.settings.autoStart) drop.start().catch(error => { window.quickBridge.startError = error.message })
