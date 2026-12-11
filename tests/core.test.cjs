const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { QuickBridge } = require('../server/core.cjs')

function fakeWindowsExecutable() {
  const buffer = Buffer.alloc(1024)
  buffer.write('MZ', 0, 'ascii')
  buffer.writeUInt32LE(128, 0x3c)
  buffer.write('PE\0\0', 128, 'ascii')
  buffer.writeUInt16LE(process.arch === 'ia32' ? 0x14c : process.arch === 'arm64' ? 0xaa64 : 0x8664, 132)
  buffer.writeUInt16LE(1, 134)
  buffer.writeUInt16LE(process.arch === 'ia32' ? 0xe0 : 0xf0, 148)
  buffer.writeUInt16LE(process.arch === 'ia32' ? 0x10b : 0x20b, 152)
  const section = 152 + (process.arch === 'ia32' ? 0xe0 : 0xf0)
  buffer.writeUInt32LE(512, section + 16)
  buffer.writeUInt32LE(512, section + 20)
  return buffer
}

async function withDrop(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'quickbridge-'))
  const source = path.join(root, 'source')
  await fs.mkdir(source)
  await fs.writeFile(path.join(source, 'hello.txt'), 'hello quickbridge')
  const drop = new QuickBridge({ dataDir: path.join(root, 'data'), siteDir: path.resolve(__dirname, '../dist') })
  await drop.updateSettings({ ip: '127.0.0.1', port: 45678 + Math.floor(Math.random() * 1000), allowUpload: true })
  await drop.start()
  try { return await fn(drop, root, `http://127.0.0.1:${drop.state.settings.port}`) } finally { await drop.stop(); await fs.rm(root, { recursive: true, force: true }) }
}

test('shares are public and directory browse/download works', async () => withDrop(async (drop, root, base) => {
  const item = (await drop.addPaths([path.join(root, 'source')]))[0]
  let response = await fetch(`${base}/api/shares`)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).shares[0].id, item.id)
  response = await fetch(`${base}/api/shares/${item.id}/browse`)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).entries[0].name, 'hello.txt')
  response = await fetch(`${base}/api/shares/${item.id}/download?path=hello.txt`)
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'hello quickbridge')
}))

test('upload saves into data uploads when enabled', async () => withDrop(async (drop, root, base) => {
  const upload = await fetch(`${base}/api/uploads?name=note.txt`, { method: 'POST', body: 'uploaded' })
  assert.equal(upload.status, 201)
  const uploaded = await upload.json()
  assert.equal((await fs.readFile(path.join(root, 'data', 'uploads', 'note.txt'))).toString(), 'uploaded')
  assert.equal(uploaded.type, 'file')
  assert.equal(uploaded.name, 'note.txt')
  assert.equal(drop.state.shares[0].id, uploaded.id)
  const restarted = new QuickBridge({ dataDir: path.join(root, 'data'), siteDir: path.resolve(__dirname, '../dist') })
  const snapshot = await restarted.snapshot()
  assert.equal(snapshot.shares[0].id, uploaded.id)
  assert.equal(snapshot.shares[0].status, 'active')
  const downloaded = await fetch(`${base}/api/shares/${uploaded.id}/download`)
  assert.equal(downloaded.status, 200)
  assert.equal(await downloaded.text(), 'uploaded')
}))

test('remove deletes uploaded file on disk but leaves user-shared files untouched', async () => withDrop(async (drop, root, base) => {
  const upload = await fetch(`${base}/api/uploads?name=drop-me.txt`, { method: 'POST', body: 'bye' })
  assert.equal(upload.status, 201)
  const uploaded = await upload.json()
  assert.equal(uploaded.fromUpload, true)
  const external = (await drop.addPaths([path.join(root, 'source', 'hello.txt')]))[0]
  assert.equal(external.fromUpload, false)

  await drop.remove(uploaded.id)
  await assert.rejects(() => fs.access(path.join(root, 'data', 'uploads', 'drop-me.txt')))
  assert.equal(drop.state.shares.find(x => x.id === uploaded.id), undefined)
  // 用户自选的分享源文件不被动
  assert.equal((await fs.readFile(path.join(root, 'source', 'hello.txt'), 'utf8')), 'hello quickbridge')
  assert.equal(drop.state.shares.find(x => x.id === external.id).type, 'file')
}))

test('remove on an already-missing upload resolves without throwing', async () => withDrop(async (drop, root, base) => {
  const upload = await fetch(`${base}/api/uploads?name=vanish.txt`, { method: 'POST', body: 'x' })
  const uploaded = await upload.json()
  await fs.unlink(path.join(root, 'data', 'uploads', 'vanish.txt'))
  await drop.remove(uploaded.id)
  assert.equal(drop.state.shares.length, 0)
}))

test('clear deletes every inbox file but keeps user-shared source files', async () => withDrop(async (drop, root, base) => {
  await fetch(`${base}/api/uploads?name=a.txt`, { method: 'POST', body: 'a' })
  await fetch(`${base}/api/uploads?name=b.txt`, { method: 'POST', body: 'b' })
  await drop.addPaths([path.join(root, 'source', 'hello.txt')])
  await drop.clear()
  await assert.rejects(() => fs.access(path.join(root, 'data', 'uploads', 'a.txt')))
  await assert.rejects(() => fs.access(path.join(root, 'data', 'uploads', 'b.txt')))
  assert.equal((await fs.readFile(path.join(root, 'source', 'hello.txt'), 'utf8')), 'hello quickbridge')
  assert.equal(drop.state.shares.length, 0)
}))

test('listUploads and deleteUpload manage the inbox', async () => withDrop(async (drop, root, base) => {
  const snapshot = await drop.snapshot()
  assert.equal(snapshot.uploadsDir, path.join(root, 'data', 'uploads'))

  await fetch(`${base}/api/uploads?name=one.txt`, { method: 'POST', body: 'one' })
  await new Promise(r => setTimeout(r, 20))
  await fetch(`${base}/api/uploads?name=two.txt`, { method: 'POST', body: 'two-two' })

  let inbox = await drop.listUploads()
  assert.equal(inbox.files.length, 2)
  assert.equal(inbox.dir, path.join(root, 'data', 'uploads'))
  // 最新修改的排在前面
  assert.equal(inbox.files[0].name, 'two.txt')
  assert.equal(inbox.files[0].size, 7)
  assert.ok(inbox.files[0].modifiedAt)

  const shareCount = drop.state.shares.length
  await drop.deleteUpload('one.txt')
  await assert.rejects(() => fs.access(path.join(root, 'data', 'uploads', 'one.txt')))
  await fs.access(path.join(root, 'data', 'uploads', 'two.txt'))
  // 删文件同时移除其公开分享条目
  assert.equal(drop.state.shares.length, shareCount - 1)

  inbox = await drop.listUploads()
  assert.equal(inbox.files.length, 1)
  assert.equal(inbox.files[0].name, 'two.txt')
}))

test('file download works publicly and token is not exposed to visitors', async () => withDrop(async (drop, root, base) => {
  const item = (await drop.addPaths([path.join(root, 'source', 'hello.txt')]))[0]
  const token = drop.state.shares.find(share => share.id === item.id).downloadToken
  // 无密码后访客可直接下载
  let response = await fetch(`${base}/api/shares/${item.id}/download`)
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'hello quickbridge')
  // 带 token 的直链同样可用
  response = await fetch(`${base}/api/shares/${item.id}/download?token=${token}`)
  assert.equal(response.status, 200)
  // 列表接口不暴露 downloadToken
  const list = await (await fetch(`${base}/api/shares`)).json()
  assert.equal(list.shares[0].downloadToken, undefined)
}))

test('public tunnel starts without any password setup', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'quickbridge-tunnel-nopw-'))
  const fakeCloudflared = { install: async target => { await fs.writeFile(target, fakeWindowsExecutable()) } }
  const { EventEmitter } = require('node:events')
  const spawnImpl = () => {
    const child = new EventEmitter()
    child.killed = false
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => { child.killed = true; child.emit('exit', 0, 'SIGINT') }
    queueMicrotask(() => { child.emit('spawn'); setTimeout(() => child.stdout.emit('data', 'https://nopw.trycloudflare.com\n'), 5) })
    return child
  }
  const drop = new QuickBridge({ dataDir: path.join(root, 'data'), siteDir: path.resolve(__dirname, '../dist'), cloudflaredModule: fakeCloudflared, spawnImpl })
  drop.server = { closeAllConnections() {}, close(callback) { callback() } }
  const snapshot = await drop.startTunnel()
  assert.equal(snapshot.tunnel.url, 'https://nopw.trycloudflare.com')
  await drop.stop()
  await fs.rm(root, { recursive: true, force: true })
})

test('public tunnel replaces a truncated Windows executable cache', async () => {
  if (process.platform !== 'win32') return
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'quickbridge-corrupt-bin-'))
  const executable = path.join(root, 'data', 'bin', 'cloudflared.exe')
  await fs.mkdir(path.dirname(executable), { recursive: true })
  await fs.writeFile(executable, fakeWindowsExecutable().subarray(0, 700))
  let installs = 0
  const fakeCloudflared = {
    install: async target => { installs++; await fs.writeFile(target, fakeWindowsExecutable()) },
  }
  const { EventEmitter } = require('node:events')
  const spawnImpl = () => {
    const child = new EventEmitter()
    child.killed = false
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => { child.killed = true; child.emit('exit', 0, 'SIGINT') }
    queueMicrotask(() => { child.emit('spawn'); setTimeout(() => child.stdout.emit('data', 'https://repaired.trycloudflare.com\n'), 5) })
    return child
  }
  const drop = new QuickBridge({ dataDir: path.join(root, 'data'), siteDir: path.resolve(__dirname, '../dist'), cloudflaredModule: fakeCloudflared, spawnImpl })
  await drop.updateSettings({ ip: '127.0.0.1', port: 47890 })
  drop.server = { closeAllConnections() {}, close(callback) { callback() } }
  const snapshot = await drop.startTunnel()
  assert.equal(installs, 1)
  assert.equal(snapshot.tunnel.url, 'https://repaired.trycloudflare.com')
  await drop.stop()
  await fs.rm(root, { recursive: true, force: true })
})

test('public tunnel reports spawn errors instead of UNKNOWN', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'quickbridge-spawn-'))
  const fakeCloudflared = {
    install: async executable => { await fs.writeFile(executable, fakeWindowsExecutable()) },
  }
  const drop = new QuickBridge({
    dataDir: path.join(root, 'data'),
    siteDir: path.resolve(__dirname, '../dist'),
    cloudflaredModule: fakeCloudflared,
    spawnImpl: () => {
      const { EventEmitter } = require('node:events')
      const child = new EventEmitter()
      child.killed = false
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => { child.killed = true }
      queueMicrotask(() => child.emit('error', Object.assign(new Error('权限不足'), { code: 'EACCES' })))
      return child
    },
  })
  await drop.updateSettings({ ip: '127.0.0.1', port: 47891 })
  drop.server = { closeAllConnections() {}, close(callback) { callback() } }
  await assert.rejects(() => drop.startTunnel(), /cloudflared 启动失败：EACCES/)
  assert.match(drop.tunnelError, /EACCES/)
  await drop.stop()
  await fs.rm(root, { recursive: true, force: true })
})

test('public tunnel retries Windows spawn UNKNOWN with shell fallback', async () => {
  if (process.platform !== 'win32') return
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'quickbridge-spawn-fallback-'))
  const fakeCloudflared = { install: async executable => { await fs.writeFile(executable, fakeWindowsExecutable()) } }
  let calls = 0
  let fallbackArgs
  const { EventEmitter } = require('node:events')
  const spawnImpl = (executable, args, options) => {
    calls++
    if (calls === 2) fallbackArgs = { executable, args, options }
    const child = new EventEmitter()
    child.killed = false
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => { child.killed = true; child.emit('exit', 0, 'SIGINT') }
    if (calls === 1) queueMicrotask(() => child.emit('error', Object.assign(new Error('unknown'), { code: 'UNKNOWN' })))
    else queueMicrotask(() => { child.emit('spawn'); setTimeout(() => child.stderr.emit('data', 'https://fallback.trycloudflare.com\n'), 5) })
    return child
  }
  const drop = new QuickBridge({ dataDir: path.join(root, 'data'), siteDir: path.resolve(__dirname, '../dist'), cloudflaredModule: fakeCloudflared, spawnImpl })
  await drop.updateSettings({ ip: '127.0.0.1', port: 47892 })
  drop.server = { closeAllConnections() {}, close(callback) { callback() } }
  const snapshot = await drop.startTunnel()
  assert.equal(calls, 2)
  assert.equal(snapshot.tunnel.url, 'https://fallback.trycloudflare.com')
  if (fallbackArgs) {
    assert.equal(fallbackArgs.args[2], 'call')
    assert.match(await fs.readFile(fallbackArgs.args[3], 'ascii'), /cloudflared\.exe.*tunnel --url/)
  }
  await drop.stop()
  await fs.rm(root, { recursive: true, force: true })
})

test('public tunnel handles synchronous Windows spawn UNKNOWN', async () => {
  if (process.platform !== 'win32') return
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'quickbridge-spawn-sync-'))
  const fakeCloudflared = { install: async executable => { await fs.writeFile(executable, fakeWindowsExecutable()) } }
  let calls = 0
  const { EventEmitter } = require('node:events')
  const spawnImpl = (executable, args) => {
    calls++
    if (calls === 1) throw Object.assign(new Error('sync unknown'), { code: 'UNKNOWN' })
    const child = new EventEmitter()
    child.killed = false
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => { child.killed = true; child.emit('exit', 0, 'SIGINT') }
    queueMicrotask(() => { child.emit('spawn'); setTimeout(() => child.stderr.emit('data', 'https://sync-fallback.trycloudflare.com\n'), 5) })
    return child
  }
  const drop = new QuickBridge({ dataDir: path.join(root, 'data'), siteDir: path.resolve(__dirname, '../dist'), cloudflaredModule: fakeCloudflared, spawnImpl })
  await drop.updateSettings({ ip: '127.0.0.1', port: 47893 })
  drop.server = { closeAllConnections() {}, close(callback) { callback() } }
  const snapshot = await drop.startTunnel()
  assert.equal(calls, 2)
  assert.equal(snapshot.tunnel.url, 'https://sync-fallback.trycloudflare.com')
  await drop.stop()
  await fs.rm(root, { recursive: true, force: true })
})

test('origin verification handles public https tunnel and blocks untrusted cross-origin requests', async () => withDrop(async (drop, root, base) => {
  // 设置模拟的公网隧道地址
  drop.tunnelUrl = 'https://demo-tunnel.trycloudflare.com'

  // 1. 本地合法 Origin 的上传应该通过（withDrop 已开启 allowUpload）
  const localRes = await fetch(`${base}/api/uploads?name=local.txt`, {
    method: 'POST',
    headers: { origin: base },
    body: 'local',
  })
  assert.equal(localRes.status, 201)

  // 2. 公网 HTTPS 隧道 Origin 的上传应该通过
  const tunnelRes = await fetch(`${base}/api/uploads?name=tunnel.txt`, {
    method: 'POST',
    headers: {
      origin: 'https://demo-tunnel.trycloudflare.com',
      host: 'demo-tunnel.trycloudflare.com',
    },
    body: 'tunnel',
  })
  assert.equal(tunnelRes.status, 201)

  // 3. 恶意第三方的跨站 Origin 应该被拒绝并返回 403 请求来源无效
  const evilRes = await fetch(`${base}/api/uploads?name=evil.txt`, {
    method: 'POST',
    headers: { origin: 'https://malicious-attacker.com' },
    body: 'evil',
  })
  assert.equal(evilRes.status, 403)
  const evilJson = await evilRes.json()
  assert.equal(evilJson.error, '请求来源无效')
}))

test('download route tolerates a decorative filename segment (wget fix)', async () => withDrop(async (drop, root, base) => {
  await fs.writeFile(path.join(root, 'source', '报告.txt'), '报告内容')
  const item = (await drop.addPaths([path.join(root, 'source', '报告.txt')]))[0]
  assert.equal(item.name, '报告.txt')

  // 带编码装饰段的直链：wget 从最后一段推导文件名
  const decorated = await fetch(`${base}/api/shares/${item.id}/download/${encodeURIComponent('报告.txt')}`)
  assert.equal(decorated.status, 200)
  assert.equal(await decorated.text(), '报告内容')
  assert.match(decorated.headers.get('content-disposition'), /filename\*=UTF-8''/)

  // 裸链接向后兼容
  const bare = await fetch(`${base}/api/shares/${item.id}/download`)
  assert.equal(bare.status, 200)
  assert.equal(await bare.text(), '报告内容')

  // 装饰段不参与磁盘解析，目录浏览仍只认 ?path=（对目录分享附加装饰段应被忽略）
  const dirItem = (await drop.addPaths([path.join(root, 'source')]))[0]
  const browse = await fetch(`${base}/api/shares/${dirItem.id}/browse/装饰/目录`)
  assert.equal(browse.status, 200)
  const browseJson = await browse.json()
  assert.ok(browseJson.entries.some(entry => entry.name === 'hello.txt'))
}))

test('text shares expose a collapsed, capped preview; file shares do not', async () => withDrop(async (drop, root, base) => {
  await drop.addPaths([path.join(root, 'source', 'hello.txt')])
  const note = await drop.createText('note', 'line one\n\nline two  '.repeat(20))
  assert.equal(note.type, 'text')
  assert.equal(typeof note.preview, 'string')
  assert.ok(!note.preview.includes('\n'))
  assert.ok(!note.preview.includes('  '))
  assert.equal(note.preview.length, 121) // 120 字符 + 省略号
  assert.ok(note.preview.endsWith('…'))

  // 列表接口同样带上 preview
  const listRes = await fetch(`${base}/api/shares`)
  const list = await listRes.json()
  const textShare = list.shares.find(x => x.type === 'text')
  assert.equal(textShare.preview, note.preview)

  // 普通文件分享不暴露 preview
  const fileEntry = list.shares.find(x => x.type === 'file')
  assert.equal(fileEntry.preview, undefined)
}))

test('snapshot returns tunnel statusText and progress fields correctly', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'quickbridge-tunnel-fields-'))
  const fakeCloudflared = { install: async executable => { await fs.writeFile(executable, fakeWindowsExecutable()) } }
  const drop = new QuickBridge({ dataDir: path.join(root, 'data'), siteDir: path.resolve(__dirname, '../dist'), cloudflaredModule: fakeCloudflared })
  const initial = await drop.snapshot()
  assert.equal(initial.tunnel.statusText, null)
  assert.equal(initial.tunnel.progress, 0)
  drop.tunnelStarting = true
  drop.tunnelStatusText = '正在下载公网组件 (45%)…'
  drop.tunnelProgress = 45
  const inProgress = await drop.snapshot()
  assert.equal(inProgress.tunnel.statusText, '正在下载公网组件 (45%)…')
  assert.equal(inProgress.tunnel.progress, 45)
  await drop.stopTunnel()
  const stopped = await drop.snapshot()
  assert.equal(stopped.tunnel.statusText, null)
  assert.equal(stopped.tunnel.progress, 0)
  await fs.rm(root, { recursive: true, force: true })
})
