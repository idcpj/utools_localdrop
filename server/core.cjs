const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const https = require('node:https')
const crypto = require('node:crypto')
const { spawn, execSync } = require('node:child_process')
const { pipeline } = require('node:stream/promises')
const { Transform } = require('node:stream')

const MAX_UPLOAD = 1024 * 1024 * 1024
const MAX_TEXT = 1024 * 1024
const MAX_BROWSE_ENTRIES = 10000
const MAX_ARCHIVE_ENTRIES = 20000
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.avif': 'image/avif' }

function addresses() {
  return Object.entries(os.networkInterfaces()).flatMap(([name, list]) => (list || [])
    .filter(x => x.family === 'IPv4' && !x.internal && x.address !== '0.0.0.0' && !x.address.startsWith('169.254.'))
    .map(x => ({ name, address: x.address })))
}

function safeName(value) {
  return String(value || '未命名').replace(/[\\/\x00-\x1f\x7f<>:"|?*]/g, '_').replace(/^\.+$/, '_').slice(0, 180).trim() || '未命名'
}

function textPreview(item) {
  if (item.type !== 'text' || typeof item.textContent !== 'string') return undefined
  const flat = item.textContent.replace(/\s+/g, ' ').trim()
  return flat.length > 120 ? `${flat.slice(0, 120)}…` : flat
}

function publicShare(item) {
  const base = { id: item.id, type: item.type, name: item.name, size: item.size || 0, createdAt: item.createdAt, status: item.status || 'active', fromUpload: !!item.fromUpload }
  if (item.type === 'text') base.preview = textPreview(item)
  return base
}

function json(res, code, value) {
  const body = Buffer.from(JSON.stringify(value))
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  res.end(body)
}

async function readJson(req, max = 1024 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > max) throw Object.assign(new Error('请求内容过大'), { code: 413 })
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw Object.assign(new Error('JSON 格式无效'), { code: 400 }) }
}

function inside(root, target) {
  const rel = path.relative(root, target)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

function decodeSegments(raw) {
  return raw.split('/').filter(Boolean).map(segment => {
    let decoded
    try { decoded = decodeURIComponent(segment) } catch { throw Object.assign(new Error('路径编码无效'), { code: 400 }) }
    if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) throw Object.assign(new Error('路径无效'), { code: 400 })
    return decoded
  })
}

// A failed/interrupted GitHub download can leave a file that starts with MZ/PE
// but is still not executable. Windows reports that case as "not a valid
// application", so validate the PE layout before handing it to spawn().
async function validWindowsExecutable(file) {
  const stat = await fsp.stat(file).catch(() => null)
  if (!stat?.isFile() || stat.size < 1024) return false
  const handle = await fsp.open(file, 'r').catch(() => null)
  if (!handle) return false
  try {
    const header = Buffer.alloc(Math.min(stat.size, 4096))
    await handle.read(header, 0, header.length, 0)
    if (header[0] !== 0x4d || header[1] !== 0x5a) return false
    const peOffset = header.readUInt32LE(0x3c)
    if (peOffset < 0x40 || peOffset + 24 > stat.size) return false
    const required = peOffset + 24
    if (required > header.length) {
      const expanded = Buffer.alloc(Math.min(stat.size, required + 256))
      await handle.read(expanded, 0, expanded.length, 0)
      return validPeBuffer(expanded, stat.size)
    }
    return validPeBuffer(header, stat.size)
  } finally {
    await handle.close().catch(() => {})
  }
}

function validPeBuffer(buffer, fileSize) {
  const peOffset = buffer.readUInt32LE(0x3c)
  if (peOffset + 24 > buffer.length || buffer.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') return false
  const machine = buffer.readUInt16LE(peOffset + 4)
  const expectedMachine = process.arch === 'ia32' ? 0x14c : process.arch === 'arm64' ? 0xaa64 : 0x8664
  if (machine !== expectedMachine) return false
  const sections = buffer.readUInt16LE(peOffset + 6)
  const optionalSize = buffer.readUInt16LE(peOffset + 20)
  const optionalOffset = peOffset + 24
  if (!sections || optionalOffset + optionalSize > buffer.length) return false
  const optionalMagic = buffer.readUInt16LE(optionalOffset)
  if ((machine === 0x14c && optionalMagic !== 0x10b) || (machine !== 0x14c && optionalMagic !== 0x20b)) return false
  const sectionOffset = optionalOffset + optionalSize
  if (sectionOffset + sections * 40 > buffer.length) return false
  for (let index = 0; index < sections; index++) {
    const offset = sectionOffset + index * 40
    const rawSize = buffer.readUInt32LE(offset + 16)
    const rawOffset = buffer.readUInt32LE(offset + 20)
    if (rawSize && (rawOffset < 512 || rawOffset + rawSize > fileSize)) return false
  }
  return true
}

const GITHUB_DOWNLOAD_BASE = 'https://github.com/cloudflare/cloudflared/releases/latest/download/'
const MIRROR_PREFIXES = [
  'https://ghfast.top/',
  'https://ghproxy.net/',
  '' // 官方 GitHub 源直连兜底
]

function getCloudflaredFileName() {
  const platform = process.platform
  const arch = process.arch
  if (platform === 'win32') {
    return arch === 'ia32' ? 'cloudflared-windows-386.exe' : 'cloudflared-windows-amd64.exe'
  }
  if (platform === 'darwin') {
    return arch === 'arm64' ? 'cloudflared-darwin-arm64.tgz' : 'cloudflared-darwin-amd64.tgz'
  }
  if (platform === 'linux') {
    const map = { arm64: 'cloudflared-linux-arm64', arm: 'cloudflared-linux-arm', x64: 'cloudflared-linux-amd64', ia32: 'cloudflared-linux-386' }
    return map[arch] || 'cloudflared-linux-amd64'
  }
  throw new Error(`不支持的系统平台: ${platform}`)
}

function fetchWithRedirect(initialUrl, maxRedirects = 5, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    const doRequest = (currentUrl, redirectsLeft) => {
      let parsed
      try { parsed = new URL(currentUrl) } catch (err) { return reject(err) }
      const client = parsed.protocol === 'http:' ? http : https
      const req = client.get(currentUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': '*/*'
        }
      }, res => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume()
          if (redirectsLeft <= 0) return reject(new Error('重定向次数过多'))
          const nextUrl = new URL(res.headers.location, currentUrl).toString()
          return doRequest(nextUrl, redirectsLeft - 1)
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume()
          return reject(new Error(`HTTP 响应码异常：${res.statusCode}`))
        }
        resolve(res)
      })
      req.on('error', reject)
      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error(`连接超时（${timeoutMs}ms）`))
      })
    }
    doRequest(initialUrl, maxRedirects)
  })
}

async function downloadFileWithProgress(url, tempFile, onProgress) {
  const res = await fetchWithRedirect(url)
  const total = parseInt(res.headers['content-length'], 10) || 0
  let received = 0
  const out = fs.createWriteStream(tempFile)

  await new Promise((resolve, reject) => {
    let timer = null
    const resetTimer = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        res.destroy(new Error('下载传输停滞超时'))
      }, 30000)
    }
    resetTimer()

    res.on('data', chunk => {
      received += chunk.length
      resetTimer()
      if (total > 0 && onProgress) {
        const percent = Math.min(99, Math.floor((received / total) * 100))
        onProgress(percent, received, total)
      }
    })
    res.pipe(out)
    out.on('finish', () => {
      clearTimeout(timer)
      out.close(resolve)
    })
    const fail = err => {
      clearTimeout(timer)
      out.close(() => { fsp.rm(tempFile, { force: true }).catch(() => {}) })
      reject(err)
    }
    res.on('error', fail)
    out.on('error', fail)
  })
}

async function downloadCloudflaredWithMirrors(executable, { onStatus, onProgress } = {}) {
  const fileName = getCloudflaredFileName()
  const dir = path.dirname(executable)
  await fsp.mkdir(dir, { recursive: true })
  let downloaded = false
  let lastError = null
  const tempFile = `${executable}.${Date.now()}.tmp`

  for (let index = 0; index < MIRROR_PREFIXES.length; index++) {
    const prefix = MIRROR_PREFIXES[index]
    const downloadUrl = `${prefix}${GITHUB_DOWNLOAD_BASE}${fileName}`
    const sourceLabel = prefix ? `国内镜像源 #${index + 1}` : 'GitHub 官方源'
    try {
      if (onStatus) onStatus(`正在通过 ${sourceLabel} 下载公网组件 (约50MB)…`)
      if (onProgress) onProgress(0, 0, 0)
      await downloadFileWithProgress(downloadUrl, tempFile, onProgress)

      if (process.platform === 'darwin') {
        execSync(`tar -xzf "${path.basename(tempFile)}"`, { cwd: dir })
        await fsp.rm(tempFile, { force: true }).catch(() => {})
        const extracted = path.join(dir, 'cloudflared')
        await fsp.rename(extracted, executable)
      } else {
        await fsp.rename(tempFile, executable)
      }

      if (process.platform === 'win32') {
        const isValid = await validWindowsExecutable(executable)
        if (isValid) {
          downloaded = true
          break
        } else {
          await fsp.rm(executable, { force: true }).catch(() => {})
          throw new Error('下载文件校验失败（PE 结构不完整）')
        }
      } else {
        await fsp.chmod(executable, 0o755).catch(() => {})
        const stat = await fsp.stat(executable).catch(() => null)
        if (stat?.isFile() && stat.size >= 1024) {
          downloaded = true
          break
        } else {
          await fsp.rm(executable, { force: true }).catch(() => {})
          throw new Error('下载文件校验失败（文件大小异常）')
        }
      }
    } catch (err) {
      lastError = err
      await fsp.rm(tempFile, { force: true }).catch(() => {})
    }
  }

  if (!downloaded) {
    const binName = path.basename(executable)
    throw new Error(
      `cloudflared 下载失败（已尝试加速镜像与官方源）：${lastError?.message || '下载超时或不可用'}。` +
      `离线方案：您可以访问 https://github.com/cloudflare/cloudflared/releases 下载 ${fileName}，重命名为 ${binName} 后放入：${dir}`
    )
  }
}


async function resolveShared(item, parts) {
  const root = await fsp.realpath(item.sourcePath)
  const rootStat = await fsp.stat(root)
  if (item.type === 'file' && parts.length) throw Object.assign(new Error('路径无效'), { code: 400 })
  if (item.type === 'directory' && !rootStat.isDirectory()) throw Object.assign(new Error('分享源已失效'), { code: 404 })
  if (item.type === 'file' && !rootStat.isFile()) throw Object.assign(new Error('分享源已失效'), { code: 404 })
  const candidate = path.join(root, ...parts)
  const target = await fsp.realpath(candidate)
  if (!inside(root, target)) throw Object.assign(new Error('禁止访问分享目录之外的文件'), { code: 403 })
  return { target, stat: await fsp.stat(target) }
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    table[n] = c >>> 0
  }
  return table
})()

// 边读边算 CRC32 的 Transform，输出与输入完全一致，供打包 ZIP 时流式使用
class Crc32Transform extends Transform {
  constructor() { super(); this.crc32 = 0xFFFFFFFF }
  _transform(chunk, encoding, callback) {
    let c = this.crc32
    for (let i = 0; i < chunk.length; i++) c = CRC32_TABLE[(c ^ chunk[i]) & 0xFF] ^ (c >>> 8)
    this.crc32 = c >>> 0
    callback(null, chunk)
  }
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear())
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  }
}

function buildLocalZipHeader(nameBuf, dos) {
  const header = Buffer.alloc(30)
  header.writeUInt32LE(0x04034B50, 0) // 本地文件头签名
  header.writeUInt16LE(20, 4) // 解压所需版本
  header.writeUInt16LE(0x0808, 6) // data descriptor | UTF-8 文件名
  header.writeUInt16LE(0, 8) // stored，不压缩
  header.writeUInt16LE(dos.time, 10)
  header.writeUInt16LE(dos.date, 12)
  header.writeUInt32LE(0, 14) // crc/sizes 先置 0，由 data descriptor 后补
  header.writeUInt32LE(0, 18)
  header.writeUInt32LE(0, 22)
  header.writeUInt16LE(nameBuf.length, 26)
  header.writeUInt16LE(0, 28)
  return header
}

function buildZipDataDescriptor(crc, size) {
  const buffer = Buffer.alloc(16)
  buffer.writeUInt32LE(0x08074B50, 0)
  buffer.writeUInt32LE(crc, 4)
  buffer.writeUInt32LE(size, 8)
  buffer.writeUInt32LE(size, 12)
  return buffer
}

function buildCentralZipHeader(entry) {
  const header = Buffer.alloc(46)
  header.writeUInt32LE(0x02014B50, 0) // 中央目录头签名
  header.writeUInt16LE(20, 4)
  header.writeUInt16LE(20, 6)
  header.writeUInt16LE(0x0808, 8)
  header.writeUInt16LE(0, 10)
  header.writeUInt16LE(entry.time, 12)
  header.writeUInt16LE(entry.date, 14)
  header.writeUInt32LE(entry.crc, 16)
  header.writeUInt32LE(entry.size, 20)
  header.writeUInt32LE(entry.size, 24)
  header.writeUInt16LE(entry.name.length, 28)
  header.writeUInt16LE(0, 30)
  header.writeUInt16LE(0, 32)
  header.writeUInt16LE(0, 34)
  header.writeUInt16LE(0, 36)
  header.writeUInt32LE(0, 38)
  header.writeUInt32LE(entry.localOffset, 42)
  return header
}

function buildZipEocd(count, centralSize, centralOffset) {
  const buffer = Buffer.alloc(22)
  buffer.writeUInt32LE(0x06054B50, 0) // EOCD 签名
  buffer.writeUInt16LE(0, 4)
  buffer.writeUInt16LE(0, 6)
  buffer.writeUInt16LE(count, 8)
  buffer.writeUInt16LE(count, 10)
  buffer.writeUInt32LE(centralSize, 12)
  buffer.writeUInt32LE(centralOffset, 16)
  buffer.writeUInt16LE(0, 20)
  return buffer
}

const ABORT_ZIP = Object.assign(new Error('下载已取消'), { code: 'ABORTED' })

// 把 baseDir（已 realpath 且在 root 之内）流式打包为 ZIP 写入 res，不把文件读进内存
async function pipeDirectoryZip(res, root, baseDir) {
  let aborted = false
  res.once('close', () => { aborted = true })
  const central = []
  let offset = 0
  let entryCount = 0

  function writeChunk(chunk) {
    return new Promise((resolve, reject) => {
      if (res.destroyed || res.writableEnded) return reject(ABORT_ZIP)
      if (res.write(chunk)) return resolve()
      const cleanup = () => { res.off('drain', onDrain); res.off('error', onError); res.off('close', onClose) }
      const onDrain = () => { cleanup(); resolve() }
      const onError = error => { cleanup(); reject(error) }
      const onClose = () => { cleanup(); reject(ABORT_ZIP) }
      res.once('drain', onDrain)
      res.once('error', onError)
      res.once('close', onClose)
    })
  }

  async function writeEntry(abs, st) {
    const name = Buffer.from(path.relative(root, abs).split(path.sep).join('/'), 'utf8')
    const dos = dosDateTime(st.mtime)
    const localOffset = offset
    res.write(buildLocalZipHeader(name, dos))
    res.write(name)
    offset += 30 + name.length
    const fileStream = fs.createReadStream(abs)
    const crcStream = fileStream.pipe(new Crc32Transform())
    let size = 0
    try {
      for await (const chunk of crcStream) {
        if (aborted) throw ABORT_ZIP
        await writeChunk(chunk)
        size += chunk.length
      }
    } finally {
      fileStream.destroy()
      crcStream.destroy()
    }
    const crc = (~crcStream.crc32) >>> 0
    res.write(buildZipDataDescriptor(crc, size))
    offset += size + 16
    central.push({ name, crc, size, time: dos.time, date: dos.date, localOffset })
  }

  async function walk(absDir) {
    if (aborted || entryCount >= MAX_ARCHIVE_ENTRIES) return
    let names
    try { names = await fsp.readdir(absDir, { withFileTypes: true }) } catch { return }
    for (const entry of names) {
      if (aborted) throw ABORT_ZIP
      if (entryCount >= MAX_ARCHIVE_ENTRIES) return
      let realAbs
      try { realAbs = await fsp.realpath(path.join(absDir, entry.name)) } catch { continue }
      if (!inside(root, realAbs)) continue // 逃逸出分享根的符号链接跳过
      let st
      try { st = await fsp.stat(realAbs) } catch { continue }
      if (st.isDirectory()) await walk(realAbs)
      else if (st.isFile()) {
        await writeEntry(realAbs, st)
        entryCount++
      }
    }
  }

  await walk(baseDir)
  const centralOffset = offset
  for (const entry of central) {
    res.write(buildCentralZipHeader(entry))
    res.write(entry.name)
    offset += 46 + entry.name.length
  }
  res.write(buildZipEocd(central.length, offset - centralOffset, centralOffset))
  res.end()
}

class QuickBridge {
  constructor({ dataDir, siteDir, spawnImpl = spawn, cloudflaredModule = null }) {
    this.dataDir = dataDir
    this.siteDir = siteDir
    this.spawnImpl = spawnImpl
    this.cloudflaredModule = cloudflaredModule
    fs.mkdirSync(dataDir, { recursive: true })
    this.file = path.join(dataDir, 'state.json')
    this.uploadsDir = path.join(dataDir, 'uploads')
    let saved = {}
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
    saved.settings = saved.settings || {}
    delete saved.settings.passwordHash // 旧版本的站点密码已随功能一并移除
    this.state = { settings: { port: 43881, ip: addresses()[0]?.address || '127.0.0.1', autoStart: false, allowUpload: false, ...saved.settings }, shares: saved.shares || [] }
    this.server = null
    this.tunnel = null
    this.tunnelUrl = null
    this.tunnelError = null
    this.tunnelStarting = false
    this.tunnelStatusText = null
    this.tunnelProgress = 0
    this.tunnelPromise = null
    this.tunnelGeneration = 0
  }

  persist() {
    const tmp = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }

  async snapshot() {
    const shares = await Promise.all(this.state.shares.map(async item => {
      let status = 'active', size = item.size || 0
      if (item.sourcePath) {
        try {
          const stat = await fsp.stat(item.sourcePath)
          if ((item.type === 'file' && !stat.isFile()) || (item.type === 'directory' && !stat.isDirectory())) status = 'missing'
          else size = item.type === 'file' ? stat.size : 0
        } catch { status = 'missing' }
      }
      return publicShare({ ...item, status, size })
    }))
    const settings = this.state.settings
    return { settings: { ...settings }, shares, running: !!this.server, addresses: addresses(), url: this.server ? `http://${settings.ip}:${settings.port}` : null, uploadsDir: this.uploadsDir, tunnel: { running: !!this.tunnel, starting: this.tunnelStarting, url: this.tunnelUrl, error: this.tunnelError, statusText: this.tunnelStatusText, progress: this.tunnelProgress } }
  }

  async createText(name, text) {
    if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > MAX_TEXT) throw new Error('文本不能为空且不能超过 1 MB')
    const item = { id: crypto.randomUUID(), type: 'text', name: safeName(name || '文本分享'), textContent: text, size: Buffer.byteLength(text), createdAt: new Date().toISOString() }
    this.state.shares.unshift(item)
    this.persist()
    return publicShare(item)
  }

  async addPaths(paths) {
    const added = []
    for (const value of paths) {
      const sourcePath = path.resolve(String(value))
      const stat = await fsp.stat(sourcePath)
      const type = stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : null
      if (!type) throw new Error(`不支持此文件类型：${path.basename(sourcePath)}`)
      const item = { id: crypto.randomUUID(), type, name: safeName(path.basename(sourcePath)), sourcePath, size: stat.isFile() ? stat.size : 0, createdAt: new Date().toISOString() }
      this.state.shares.unshift(item)
      added.push(publicShare(item))
    }
    this.persist()
    return added
  }

  // 只有收件箱（访客上传）的文件可以被删除分享时顺带从磁盘清理；
  // 用户自选的分享源可能在任意路径，绝不能动磁盘。
  async remove(id) {
    const item = this.state.shares.find(x => x.id === id)
    if (item && item.type === 'file' && item.sourcePath && inside(this.uploadsDir, path.resolve(item.sourcePath))) {
      await fsp.unlink(item.sourcePath).catch(() => {})
    }
    this.state.shares = this.state.shares.filter(x => x.id !== id)
    this.persist()
  }

  async clear() {
    for (const item of this.state.shares) {
      if (item.type === 'file' && item.sourcePath && inside(this.uploadsDir, path.resolve(item.sourcePath))) {
        await fsp.unlink(item.sourcePath).catch(() => {})
      }
    }
    this.state.shares = []
    this.persist()
  }

  async listUploads() {
    let entries = []
    try { entries = await fsp.readdir(this.uploadsDir, { withFileTypes: true }) } catch { return { dir: this.uploadsDir, files: [] } }
    const files = []
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const resolved = await fsp.realpath(path.join(this.uploadsDir, entry.name)).catch(() => null)
      if (!resolved || !inside(this.uploadsDir, resolved)) continue // 防符号链接逃逸
      const stat = await fsp.stat(resolved).catch(() => null)
      if (!stat || !stat.isFile()) continue
      files.push({ name: entry.name, size: stat.size, modifiedAt: stat.mtime.toISOString() })
    }
    files.sort((a, b) => (a.modifiedAt < b.modifiedAt ? 1 : a.modifiedAt > b.modifiedAt ? -1 : 0))
    return { dir: this.uploadsDir, files: files.slice(0, 500) }
  }

  async deleteUpload(raw) {
    raw = String(raw || '')
    if (!raw || Buffer.byteLength(raw) > 512 || raw === '.' || raw === '..' || raw.includes('/') || raw.includes('\\')) {
      throw Object.assign(new Error('文件名无效'), { code: 400 })
    }
    if (!inside(this.uploadsDir, path.resolve(path.join(this.uploadsDir, raw)))) {
      throw Object.assign(new Error('文件名无效'), { code: 400 })
    }
    const resolved = await fsp.realpath(path.join(this.uploadsDir, raw)).catch(() => null)
    if (!resolved || !inside(this.uploadsDir, resolved)) throw Object.assign(new Error('文件不存在'), { code: 404 })
    const stat = await fsp.stat(resolved).catch(() => null)
    if (!stat || !stat.isFile()) throw Object.assign(new Error('文件不是普通文件'), { code: 400 })
    // 先匹配指向该文件的公开分享条目（必须在 unlink 之前，否则 realpath 已失效）
    // 删文件 = 删分享，双向一致
    const removeIds = new Set()
    for (const share of this.state.shares) {
      if (share.type !== 'file' || !share.sourcePath) continue
      const shareResolved = await fsp.realpath(share.sourcePath).catch(() => null)
      if (shareResolved === resolved) removeIds.add(share.id)
    }
    await fsp.unlink(resolved)
    this.state.shares = this.state.shares.filter(x => !removeIds.has(x.id))
    this.persist()
    return { ok: true }
  }

  async updateSettings(patch) {
    const old = { ...this.state.settings }
    if (patch.ip !== undefined) {
      if (patch.ip !== '127.0.0.1' && !addresses().some(x => x.address === patch.ip)) throw new Error('请选择当前可用的本机 IP')
      this.state.settings.ip = patch.ip
    }
    if (patch.port !== undefined) {
      const port = Number(patch.port)
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('端口需在 1024 到 65535 之间')
      this.state.settings.port = port
    }
    if (patch.autoStart !== undefined) this.state.settings.autoStart = !!patch.autoStart
    if (patch.allowUpload !== undefined) this.state.settings.allowUpload = !!patch.allowUpload
    if (this.server && (old.ip !== this.state.settings.ip || old.port !== this.state.settings.port)) {
      await this.stop()
      try { await this.start() } catch (error) {
        this.state.settings = old
        await this.start().catch(() => {})
        throw error
      }
    }
    this.persist()
    return this.snapshot()
  }

  async start() {
    if (this.server) return this.snapshot()
    const server = http.createServer((req, res) => this.handle(req, res).catch(error => {
      if (!res.headersSent) json(res, Number.isInteger(error.code) ? error.code : 500, { error: Number.isInteger(error.code) ? error.message : '服务处理失败' })
      else res.destroy()
    }))
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.state.settings.port, this.state.settings.ip, () => { server.off('error', reject); resolve() })
    }).catch(error => { throw new Error(error.code === 'EADDRINUSE' ? `端口 ${this.state.settings.port} 已被占用` : `服务启动失败：${error.message}`) })
    this.server = server
    return this.snapshot()
  }

  async stop() {
    await this.stopTunnel()
    if (!this.server) return this.snapshot()
    const server = this.server
    this.server = null
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
    return this.snapshot()
  }

  async startTunnel() {
    if (this.tunnel) return this.snapshot()
    if (this.tunnelPromise) return this.tunnelPromise
    const generation = ++this.tunnelGeneration
    this.tunnelStarting = true
    this.tunnelError = null
    this.tunnelStatusText = '正在准备启动公网隧道…'
    this.tunnelProgress = 0
    this.tunnelPromise = (async () => {
      if (!this.server) await this.start()
      const binName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
      const executable = path.join(this.dataDir, 'bin', binName)
      await fsp.mkdir(path.dirname(executable), { recursive: true })

      const isWin = process.platform === 'win32'
      const checkValid = async () => {
        if (isWin) return validWindowsExecutable(executable)
        const stat = await fsp.stat(executable).catch(() => null)
        return !!stat?.isFile() && stat.size >= 1024
      }

      let isValid = await checkValid()
      if (!isValid) {
        if (this.cloudflaredModule && typeof this.cloudflaredModule.install === 'function') {
          let installed = false
          let lastInstallError = null
          for (let attempt = 1; attempt <= 3 && !installed; attempt++) {
            await fsp.rm(executable, { force: true }).catch(() => {})
            try { await this.cloudflaredModule.install(executable) } catch (error) { lastInstallError = error }
            installed = await checkValid()
          }
          if (!installed && lastInstallError) throw new Error(`cloudflared 下载失败：${lastInstallError.message || lastInstallError}`)
        } else {
          this.tunnelStatusText = '正在准备下载公网组件…'
          this.tunnelProgress = 0
          await downloadCloudflaredWithMirrors(executable, {
            onStatus: text => {
              this.tunnelStatusText = text
            },
            onProgress: (percent) => {
              this.tunnelProgress = percent
              this.tunnelStatusText = `正在下载公网组件 (${percent}%)…`
            }
          })
        }
      }

      if (generation !== this.tunnelGeneration || !this.server) throw new Error('公网隧道启动已取消')
      const validExecutable = await checkValid()
      if (!validExecutable) throw new Error(`cloudflared 二进制下载不完整或与当前系统不兼容，请重试：${executable}`)
      if (!isWin) await fsp.chmod(executable, 0o755).catch(() => {})
      const localUrl = `http://${this.state.settings.ip}:${this.state.settings.port}`
      const args = ['tunnel', '--url', localUrl, '--protocol', 'http2']
      const spawnOptions = {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        windowsVerbatimArguments: false,
        shell: false,
      }
      const spawnWindowsFallback = () => {
        const comspec = process.env.ComSpec || process.env.COMSPEC || 'cmd.exe'
        const script = path.join(path.dirname(executable), 'start-tunnel.cmd')
        const quote = value => `"${String(value).replace(/"/g, '""')}"`
        fs.writeFileSync(script, `@echo off\r\n${quote(executable)} tunnel --url ${quote(localUrl)} --protocol http2\r\n`, { encoding: 'ascii', mode: 0o600 })
        return this.spawnImpl(comspec, ['/d', '/c', 'call', script], spawnOptions)
      }
      const waitForSpawn = (child, allowUnknownFallback) => new Promise((resolve, reject) => {
        let settled = false
        const fail = error => {
          if (settled) return
          if (allowUnknownFallback && error?.code === 'UNKNOWN') {
            settled = true
            try { resolve({ fallback: true }) } catch (spawnError) { reject(spawnError) }
            return
          }
          settled = true
          reject(new Error(`cloudflared 启动失败：${error?.code || error?.message || 'unknown'}`))
        }
        child.once('spawn', () => { if (!settled) { settled = true; resolve({ child }) } })
        child.once('error', fail)
      })
      let child
      if (process.platform === 'win32') {
        let firstChild
        try { firstChild = this.spawnImpl(executable, args, spawnOptions) } catch (error) {
          if (error?.code !== 'UNKNOWN') throw new Error(`cloudflared 启动失败：${error?.code || error?.message || 'unknown'}`)
        }
        if (firstChild) {
          const firstResult = await waitForSpawn(firstChild, true)
          child = firstResult.child
        }
        if (!child) {
          let fallback
          try { fallback = spawnWindowsFallback() } catch (error) { throw new Error(`cloudflared 启动失败：${error?.code || error?.message || 'unknown'}`) }
          child = (await waitForSpawn(fallback, false)).child
        }
      } else {
        try { child = this.spawnImpl(executable, args, spawnOptions) } catch (error) { throw new Error(`cloudflared 启动失败：${error?.code || error?.message || 'unknown'}`) }
        await waitForSpawn(child, false)
      }
      const tunnel = {
        process: child,
        stop: () => { if (!child.killed) child.kill('SIGINT') },
      }
      this.tunnel = tunnel
      this.tunnelStarting = true
      this.tunnelStatusText = '正在分配临时公网域名…'
      this.tunnelProgress = 100
      const connected = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('等待 Cloudflare 公网地址超时')), 60_000)
        timeout.unref?.()
        let output = ''
        const onOutput = chunk => {
          output += String(chunk)
          const match = output.match(/https:\/\/([a-z0-9-]+)\.trycloudflare\.com/i)
          if (match) {
            clearTimeout(timeout)
            this.tunnelUrl = match[0]
            this.tunnelStarting = false
            this.tunnelStatusText = null
            resolve(match[0])
          }
        }
        child.stdout?.on('data', onOutput)
        child.stderr?.on('data', onOutput)
        child.once('error', error => { clearTimeout(timeout); reject(new Error(`cloudflared 启动失败：${error.code || error.message}${output ? ` · ${output.slice(-240)}` : ''}`)) })
        child.once('exit', (code, signal) => {
          clearTimeout(timeout)
          if (this.tunnelStarting) reject(new Error(`cloudflared 启动失败（${code ?? signal ?? 'unknown'}）${output.slice(-240)}`))
          if (this.tunnel === tunnel) {
            this.tunnel = null
            this.tunnelUrl = null
            this.tunnelStarting = false
            this.tunnelStatusText = null
            this.tunnelProgress = 0
            this.tunnelError = code || signal ? `公网隧道已退出（${code ?? signal}）` : '公网隧道已退出'
          }
        })
      })
      connected.catch(error => {
        if (this.tunnel === tunnel) {
          this.tunnel = null
          this.tunnelStarting = false
          this.tunnelStatusText = null
          this.tunnelProgress = 0
          this.tunnelError = error.message || '公网隧道启动失败'
        }
        tunnel.stop()
      })
      return connected
    })()
    try { await this.tunnelPromise; return this.snapshot() }
    catch (error) { this.tunnelStarting = false; this.tunnelStatusText = null; this.tunnelProgress = 0; this.tunnel = null; this.tunnelUrl = null; this.tunnelError = error.message || '公网隧道启动失败'; throw new Error(this.tunnelError) }
    finally { this.tunnelPromise = null }
  }

  async stopTunnel() {
    this.tunnelGeneration++
    const tunnel = this.tunnel
    this.tunnel = null
    this.tunnelUrl = null
    this.tunnelStarting = false
    this.tunnelStatusText = null
    this.tunnelProgress = 0
    this.tunnelError = null
    if (tunnel) {
      try { tunnel.stop() } catch {}
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    return this.snapshot()
  }

  async handle(req, res) {
    const url = new URL(req.url, 'http://quickbridge.invalid')
    const pathname = url.pathname
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) && req.headers.origin) {
      let valid = false
      try {
        const originUrl = new URL(req.headers.origin)
        const originHost = originUrl.host.toLowerCase()
        const reqHost = req.headers.host ? req.headers.host.toLowerCase() : ''
        const fwdHost = req.headers['x-forwarded-host'] ? String(req.headers['x-forwarded-host']).split(',')[0].trim().toLowerCase() : ''
        const tunnelHost = this.tunnelUrl ? new URL(this.tunnelUrl).host.toLowerCase() : ''
        const localHosts = [
          `${this.state.settings.ip}:${this.state.settings.port}`.toLowerCase(),
          `127.0.0.1:${this.state.settings.port}`.toLowerCase(),
          `localhost:${this.state.settings.port}`.toLowerCase(),
        ]
        if (originUrl.protocol === 'http:' || originUrl.protocol === 'https:') {
          if (
            (reqHost && originHost === reqHost) ||
            (fwdHost && originHost === fwdHost) ||
            (tunnelHost && originHost === tunnelHost) ||
            localHosts.includes(originHost)
          ) {
            valid = true
          }
        }
      } catch {}
      if (!valid) return json(res, 403, { error: '请求来源无效' })
    }
    if (pathname === '/api/health') return json(res, 200, { ok: true })
    if (pathname.startsWith('/api/')) {
      if (pathname === '/api/shares' && req.method === 'GET') {
        const snap = await this.snapshot()
        return json(res, 200, { shares: snap.shares, allowUpload: snap.settings.allowUpload })
      }
      if (pathname === '/api/uploads' && req.method === 'POST') return this.upload(req, res, url)
      // 结尾的 /... 是装饰性段（如 download/报告.txt），仅用于让 wget 从 URL 推导正确文件名；
      // 文件系统解析只认 ?path= 查询参数，装饰段不参与解析。
      const match = /^\/api\/shares\/([a-f0-9-]+)\/(content|browse|download|view|archive)(\/.*)?$/.exec(pathname)
      if (match && req.method === 'GET') return this.shareRequest(req, res, match[1], match[2], url)
      return json(res, 404, { error: '接口不存在' })
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: '方法不允许' })
    return this.staticFile(pathname, res, req.method === 'HEAD')
  }

  async shareRequest(req, res, id, action, url) {
    const item = this.state.shares.find(x => x.id === id)
    if (!item) return json(res, 404, { error: '分享项不存在' })
    if (item.type === 'text') {
      if (action !== 'content') return json(res, 400, { error: '文本只能查看' })
      return json(res, 200, { name: item.name, text: item.textContent })
    }
    const parts = decodeSegments(url.searchParams.get('path') || '')
    let target, stat
    try { ({ target, stat } = await resolveShared(item, parts)) } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'EACCES') return json(res, 404, { error: '文件不存在或分享源已失效' })
      throw error
    }
    if (action === 'browse') {
      if (!stat.isDirectory()) return json(res, 400, { error: '不是文件夹' })
      const realRoot = await fsp.realpath(item.sourcePath)
      let entries = await fsp.readdir(target, { withFileTypes: true })
      if (entries.length > MAX_BROWSE_ENTRIES) entries = entries.slice(0, MAX_BROWSE_ENTRIES)
      const result = await Promise.all(entries.map(async entry => {
        try {
          const resolved = await fsp.realpath(path.join(target, entry.name))
          if (!inside(realRoot, resolved)) return null
          const s = await fsp.stat(resolved)
          return (s.isFile() || s.isDirectory()) ? { name: entry.name, type: s.isDirectory() ? 'directory' : 'file', size: s.isFile() ? s.size : 0, modifiedAt: s.mtime.toISOString() } : null
        } catch { return null }
      }))
      return json(res, 200, { name: parts.at(-1) || item.name, entries: result.filter(Boolean).sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name, 'zh') : a.type === 'directory' ? -1 : 1) })
    }
    if (action === 'view') {
      if (!stat.isFile()) return json(res, 400, { error: '不是可预览的文件' })
      const ext = path.extname(target).toLowerCase()
      const encoded = encodeURIComponent(path.basename(target)).replace(/['()]/g, escape)
      const isSvg = ext === '.svg' // svg 内联可能携带脚本，强制下载防存储型 XSS
      res.writeHead(200, {
        'Content-Type': isSvg ? 'application/octet-stream' : (MIME[ext] || 'application/octet-stream'),
        'Content-Disposition': `${isSvg ? 'attachment' : 'inline'}; filename*=UTF-8''${encoded}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      })
      const stream = fs.createReadStream(target)
      stream.once('error', error => {
        if (!res.headersSent) json(res, error.code === 'ENOENT' ? 404 : 500, { error: '文件不存在或分享源已失效' })
        else res.destroy()
      })
      stream.pipe(res)
      return
    }
    if (action === 'archive') {
      if (!stat.isDirectory()) return json(res, 400, { error: '不是文件夹' })
      const zipName = `${parts.at(-1) || item.name}.zip`
      const encoded = encodeURIComponent(zipName).replace(/['()]/g, escape)
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename*=UTF-8''${encoded}`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      })
      try {
        const root = await fsp.realpath(item.sourcePath)
        await pipeDirectoryZip(res, root, target)
      } catch (error) {
        if (!res.headersSent) json(res, Number.isInteger(error.code) ? error.code : 500, { error: error.message || '服务处理失败' })
        else res.destroy()
      }
      return
    }
    if (action !== 'download' || !stat.isFile()) return json(res, 400, { error: '不是可下载的文件' })
    const filename = path.basename(target)
    const encoded = encodeURIComponent(filename).replace(/['()]/g, escape)
    const headers = { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encoded}`, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff' }
    let start = 0, end = stat.size - 1, status = 200
    if (req.headers.range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range)
      if (!match || (!match[1] && !match[2])) return json(res, 416, { error: '范围无效' })
      if (!match[1]) { start = Math.max(0, stat.size - Number(match[2])); end = stat.size - 1 }
      else { start = Number(match[1]); end = match[2] ? Number(match[2]) : stat.size - 1 }
      if (start > end || end >= stat.size) return json(res, 416, { error: '范围无效' })
      status = 206
      headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`
    }
    headers['Content-Length'] = Math.max(0, end - start + 1)
    res.writeHead(status, headers)
    if (stat.size === 0) return res.end()
    fs.createReadStream(target, { start, end }).pipe(res)
  }

  async upload(req, res, url) {
    if (!this.state.settings.allowUpload) return json(res, 403, { error: '上传已关闭' })
    const raw = url.searchParams.get('name') || ''
    if (!raw || Buffer.byteLength(raw) > 512 || raw === '.' || raw === '..' || raw.includes('/') || raw.includes('\\')) return json(res, 400, { error: '文件名无效' })
    const dir = this.uploadsDir
    await fsp.mkdir(dir, { recursive: true })
    const ext = path.extname(raw)
    const base = safeName(path.basename(raw, ext))
    let target
    for (let n = 0; n < 10000; n++) {
      target = path.join(dir, `${base}${n ? ` (${n})` : ''}${ext}`)
      try { await fsp.access(target) } catch { break }
    }
    let size = 0
    const limit = async function* (stream) {
      for await (const chunk of stream) {
        size += chunk.length
        if (size > MAX_UPLOAD) throw Object.assign(new Error('文件不能超过 1 GB'), { code: 413 })
        yield chunk
      }
    }
    try {
      await pipeline(limit(req), fs.createWriteStream(target, { flags: 'wx', mode: 0o600 }))
    } catch (error) { await fsp.unlink(target).catch(() => {}); throw error }
    const item = {
      id: crypto.randomUUID(),
      type: 'file',
      name: path.basename(target),
      sourcePath: target,
      size,
      createdAt: new Date().toISOString(),
      fromUpload: true,
    }
    this.state.shares.unshift(item)
    this.persist()
    return json(res, 201, publicShare(item))
  }

  async staticFile(pathname, res, head) {
    const file = pathname === '/' ? 'site.html' : pathname.replace(/^\/+/, '')
    if (file !== 'site.html' && !file.startsWith('assets/')) return json(res, 404, { error: '页面不存在' })
    const target = path.resolve(this.siteDir, file)
    if (!inside(this.siteDir, target)) return json(res, 403, { error: '禁止访问' })
    let stat
    try { stat = await fsp.stat(target) } catch { return json(res, 404, { error: '页面不存在' }) }
    if (!stat.isFile()) return json(res, 404, { error: '页面不存在' })
    res.writeHead(200, { 'Content-Type': MIME[path.extname(target)] || 'application/octet-stream', 'Content-Length': stat.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    if (head) return res.end()
    fs.createReadStream(target).pipe(res)
  }
}

module.exports = { QuickBridge, addresses, safeName, decodeSegments, inside }
