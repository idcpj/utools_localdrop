const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { QuickBridge } = require('../server/core.cjs')

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04])

async function withDrop(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'quickbridge-extra-'))
  const source = path.join(root, 'source')
  await fs.mkdir(source)
  await fs.writeFile(path.join(source, 'hello.txt'), 'hello quickbridge')
  const siteDir = path.resolve(__dirname, '../dist')
  const drop = new QuickBridge({ dataDir: path.join(root, 'data'), siteDir })
  await drop.updateSettings({ ip: '127.0.0.1', port: 45678 + Math.floor(Math.random() * 1000), allowUpload: true })
  await drop.start()
  try { return await fn(drop, root, `http://127.0.0.1:${drop.state.settings.port}`, siteDir) }
  finally { await drop.stop(); await fs.rm(root, { recursive: true, force: true }) }
}

test('path traversal on browse/download is rejected and cannot read outside files', async () => withDrop(async (drop, root, base) => {
  const folder = path.join(root, 'share-folder')
  await fs.mkdir(folder, { recursive: true })
  await fs.writeFile(path.join(folder, 'inside.txt'), 'inside')
  await fs.writeFile(path.join(root, 'outside-secret.txt'), 's3cr3t-outside')
  const item = (await drop.addPaths([folder]))[0]

  const attempts = [
    `/api/shares/${item.id}/browse?path=%2e%2e%2foutside-secret.txt`,
    `/api/shares/${item.id}/download?path=%2e%2e%2foutside-secret.txt`,
    `/api/shares/${item.id}/download?path=..%2F..%2Fpackage.json`,
  ]
  for (const url of attempts) {
    const response = await fetch(`${base}${url}`)
    assert.ok([400, 403, 404].includes(response.status), `${url} -> expected 400/403/404, got ${response.status}`)
    const body = await response.text()
    assert.ok(!body.includes('s3cr3t-outside'), `${url} leaked outside-secret.txt content`)
    assert.ok(!body.includes('quickbridge'), `${url} leaked package.json content`)
  }
  // 正常的相对路径仍然可用
  const ok = await fetch(`${base}/api/shares/${item.id}/download?path=inside.txt`)
  assert.equal(ok.status, 200)
  assert.equal(await ok.text(), 'inside')
}))

test('persisted state and snapshot no longer carry downloadToken', async () => withDrop(async (drop, root, base) => {
  await drop.addPaths([path.join(root, 'source', 'hello.txt')])
  const upload = await fetch(`${base}/api/uploads?name=uploaded.txt`, { method: 'POST', body: 'uploaded-bytes' })
  assert.equal(upload.status, 201)

  const stateRaw = JSON.parse(await fs.readFile(path.join(root, 'data', 'state.json'), 'utf8'))
  assert.ok(stateRaw.shares.length >= 2)
  for (const share of stateRaw.shares) {
    assert.equal('downloadToken' in share, false, `state.json share ${share.id} still has downloadToken`)
  }

  await drop.stop()
  const restarted = new QuickBridge({ dataDir: path.join(root, 'data'), siteDir: path.resolve(__dirname, '../dist') })
  const snapshot = await restarted.snapshot()
  assert.ok(snapshot.shares.length >= 2)
  for (const share of snapshot.shares) {
    assert.equal('downloadToken' in share, false, `snapshot share ${share.id} still has downloadToken`)
  }

}))

test('text content endpoint returns name and text', async () => withDrop(async (drop, root, base) => {
  const item = await drop.createText(null, 'hello quickbridge text')
  const response = await fetch(`${base}/api/shares/${item.id}/content`)
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.text, 'hello quickbridge text')
  assert.ok(body.name, 'content response should include a name')
}))

test('view endpoint serves images inline with image content type', async () => withDrop(async (drop, root, base) => {
  const png = Buffer.concat([PNG_SIGNATURE, Buffer.from([0x00, 0x00, 0x00, 0x0d, 0x49, 0x45, 0x4e, 0x44])])
  const file = path.join(root, 'source', 'pic.png')
  await fs.writeFile(file, png)
  const item = (await drop.addPaths([file]))[0]

  const response = await fetch(`${base}/api/shares/${item.id}/view`)
  assert.equal(response.status, 200)
  assert.ok((response.headers.get('content-type') || '').startsWith('image/'), `content-type=${response.headers.get('content-type')}`)
  assert.ok((response.headers.get('content-disposition') || '').startsWith('inline'), `content-disposition=${response.headers.get('content-disposition')}`)
  assert.ok(Buffer.compare(Buffer.from(await response.arrayBuffer()), png) === 0, 'view body should be the original bytes')
}))

test('archive endpoint streams a stored zip of a folder including nested files', async () => withDrop(async (drop, root, base) => {
  const zipFolder = path.join(root, 'zip-folder')
  await fs.mkdir(path.join(zipFolder, 'subdir'), { recursive: true })
  await fs.writeFile(path.join(zipFolder, 'top.txt'), 'top contents')
  await fs.writeFile(path.join(zipFolder, 'subdir', 'deep.txt'), 'deep contents')
  const item = (await drop.addPaths([zipFolder]))[0]

  const response = await fetch(`${base}/api/shares/${item.id}/archive`)
  assert.equal(response.status, 200)
  const body = Buffer.from(await response.arrayBuffer())
  assert.ok(body.subarray(0, 4).equals(ZIP_MAGIC), 'archive body should start with PK\\x03\\x04')
  // stored 模式下文件名以明文出现在本地文件头中
  assert.ok(body.includes(Buffer.from('top.txt')), 'zip should contain top.txt')
  assert.ok(body.includes(Buffer.from('subdir')), 'zip should contain the nested subdir')
  assert.ok(body.includes(Buffer.from('deep.txt')), 'zip should contain subdir/deep.txt')
}))

test('upload rejects names containing path separators', async () => withDrop(async (drop, root, base) => {
  const response = await fetch(`${base}/api/uploads?name=a/b.txt`, { method: 'POST', body: 'should-not-save' })
  assert.equal(response.status, 400)
  await assert.rejects(() => fs.access(path.join(root, 'data', 'uploads', 'a', 'b.txt')))
  await assert.rejects(() => fs.access(path.join(root, 'data', 'uploads', 'b.txt')))
}))

test('deleteUpload rejects path traversal and leaves state.json intact', async () => withDrop(async (drop, root, base) => {
  const upload = await fetch(`${base}/api/uploads?name=safe.txt`, { method: 'POST', body: 'safe' })
  assert.equal(upload.status, 201)
  for (const bad of ['../state.json', '..\\state.json', '.', '..', '']) {
    await assert.rejects(() => drop.deleteUpload(bad), `deleteUpload(${JSON.stringify(bad)}) should reject`)
  }
  // state.json 没有被删或损坏
  const state = JSON.parse(await fs.readFile(path.join(root, 'data', 'state.json'), 'utf8'))
  assert.ok(Array.isArray(state.shares))
  // 收件箱里的正常文件依然存在
  await fs.access(path.join(root, 'data', 'uploads', 'safe.txt'))
  // 删除一个不存在的文件报 404 而不是崩掉
  await assert.rejects(() => drop.deleteUpload('nope.txt'), /404|文件不存在/)
}))
