import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  File,
  FileText,
  Folder,
  HardDrive,
  LayoutGrid,
  List,
  Search,
  ShieldAlert,
  UploadCloud,
  X,
} from 'lucide-react'
import '../styles.css'

const size = n => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n || 0} B`)

async function get(url) {
  const res = await fetch(url)
  const value = await res.json()
  if (!res.ok) throw new Error(value.error || '请求失败')
  return value
}

function contentUrl(id, action, parts = []) {
  const url = new URL(`/api/shares/${id}/${action}`, location.origin)
  if (parts.length) url.searchParams.set('path', parts.map(encodeURIComponent).join('/'))
  return url.toString()
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp', 'avif'])

function isImageName(name) {
  const i = name.lastIndexOf('.')
  return i >= 0 && IMAGE_EXTS.has(name.slice(i + 1).toLowerCase())
}

function App() {
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const toastTimer = useRef(null)
  const [booting, setBooting] = useState(true)
  const [shares, setShares] = useState([])
  const [allowUpload, setAllowUpload] = useState(false)
  const [selected, setSelected] = useState(null)
  const [parts, setParts] = useState([])
  const [entries, setEntries] = useState([])
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [isDragging, setIsDragging] = useState(false)
  const [viewMode, setViewMode] = useState(() => {
    try {
      return localStorage.getItem('quickbridge_site_view') || 'grid'
    } catch {
      return 'grid'
    }
  })
  const [upload, setUpload] = useState(null)
  const [lightbox, setLightbox] = useState(null)
  const inputRef = useRef(null)
  const searchInputRef = useRef(null)

  const showToast = msg => {
    setToast(msg)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 2400)
  }

  const changeViewMode = mode => {
    setViewMode(mode)
    try {
      localStorage.setItem('quickbridge_site_view', mode)
    } catch {}
  }

  async function loadShares() {
    const data = await get('/api/shares')
    setShares(data.shares)
    setAllowUpload(data.allowUpload)
    const params = new URLSearchParams(location.search)
    const shareId = params.get('share')
    const downloadId = params.get('download')
    if (downloadId) {
      const item = data.shares.find(x => x.id === downloadId)
      if (item?.type === 'file') {
        window.setTimeout(() => {
          window.location.assign(contentUrl(item.id, 'download'))
        }, 0)
        return
      }
    }
    if (shareId) {
      const item = data.shares.find(x => x.id === shareId)
      if (item) open(item)
    }
  }

  useEffect(() => {
    loadShares()
      .catch(e => {
        // vite dev 端口下没有内置后端，填充 mock 数据便于调试
        if (location.port === '5173' || location.port === '5178') {
          setShares([
            { id: '1', name: 'Design_System_Spec.pdf', type: 'file', size: 14155776, createdAt: Date.now() - 3600000, status: 'active' },
            { id: '2', name: 'UI_Icons_Export', type: 'directory', size: 48549888, createdAt: Date.now() - 10800000, status: 'active' },
            { id: '3', name: 'Production_Env_Config', type: 'text', size: 840, createdAt: Date.now() - 86400000, status: 'active', preview: '生产环境配置清单：数据库主机 10.0.0.12，Redis 端口 6379，关闭调试模式……' },
          ])
          setAllowUpload(true)
          return
        }
        setError(e.message)
      })
      .finally(() => setBooting(false))
  }, [])

  // Keyboard shortcut '/' to search
  useEffect(() => {
    const handleKeyDown = e => {
      if (e.key === '/' && document.activeElement !== searchInputRef.current && !selected) {
        e.preventDefault()
        searchInputRef.current?.focus()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [selected])

  // Lightbox ESC 关闭（打开时拦截冒泡，避免影响其他状态）
  useEffect(() => {
    if (!lightbox) return
    const handleLightboxKeyDown = e => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setLightbox(null)
      }
    }
    window.addEventListener('keydown', handleLightboxKeyDown)
    return () => window.removeEventListener('keydown', handleLightboxKeyDown)
  }, [lightbox])

  async function open(item) {
    setError('')
    setSelected(item)
    setParts([])
    history.replaceState(null, '', `/?share=${item.id}`)
    try {
      if (item.type === 'text') {
        const data = await get(contentUrl(item.id, 'content'))
        setText(data.text)
      } else if (item.type === 'directory') {
        const data = await get(contentUrl(item.id, 'browse'))
        setEntries(data.entries)
      }
    } catch (e) {
      setError(e.message)
    }
  }

  async function browse(next) {
    setError('')
    try {
      const data = await get(contentUrl(selected.id, 'browse', next))
      setParts(next)
      setEntries(data.entries)
    } catch (e) {
      setError(e.message)
    }
  }

  function back() {
    setSelected(null)
    setParts([])
    setText('')
    history.replaceState(null, '', '/')
  }

  function downloadFile(url, name) {
    const link = document.createElement('a')
    link.href = url
    link.download = name
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    showToast('已开始下载')
  }

  function uploadFiles(files) {
    if (!files?.length || !allowUpload) return
    const queue = Array.from(files)
    const run = index => {
      if (index >= queue.length) {
        loadShares().catch(e => setError(e.message))
        setUpload({ done: true, progress: 100, name: `${queue.length} 个文件上传成功` })
        showToast(`${queue.length} 个文件已成功发送`)
        if (inputRef.current) inputRef.current.value = ''
        return
      }
      const file = queue[index]
      const xhr = new XMLHttpRequest()
      xhr.open('POST', `/api/uploads?name=${encodeURIComponent(file.name)}`)
      xhr.upload.onprogress = event => {
        if (event.lengthComputable) {
          setUpload({
            name: file.name,
            progress: Math.round(((index + event.loaded / event.total) / queue.length) * 100),
          })
        }
      }
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          run(index + 1)
        } else {
          let message = '上传失败'
          try {
            message = JSON.parse(xhr.responseText).error || message
          } catch {}
          setError(message)
          setUpload(null)
        }
      }
      xhr.onerror = () => {
        setError('网络连接中断，上传中止')
        setUpload(null)
      }
      setUpload({ name: file.name, progress: Math.round((index / queue.length) * 100) })
      xhr.send(file)
    }
    setError('')
    run(0)
  }

  const shown = shares.filter(x => x.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()) || (x.preview || '').toLocaleLowerCase().includes(query.toLocaleLowerCase()))

  // Initial loading screen
  if (booting) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#f5f6f8] text-[#8a8b90] font-sans">
        <div className="app-icon-tile h-10 w-10 animate-pulse mb-3">
          <ArrowDownToLine size={20} />
        </div>
        <p className="text-xs">正在连接 文件驿站 分享站点…</p>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-[#f5f6f8] text-[#1b1c1e] font-sans selection:bg-black/10 selection:text-[#1b1c1e] flex flex-col">
      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2.5 rounded-lg border border-[#e4e5e9] bg-white/95 px-4 py-2.5 text-xs font-medium text-[#1b1c1e] shadow-raycast-hud backdrop-blur-md animate-in fade-in slide-in-from-bottom-2 duration-200"
        >
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#16a34a]/15 text-[#16a34a]">
            <Check size={11} strokeWidth={3} />
          </span>
          <span>{toast}</span>
        </div>
      )}

      {/* Image Lightbox Preview */}
      {lightbox && (
        <div
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/80 p-6"
          onClick={() => setLightbox(null)}
        >
          <img
            src={lightbox.url}
            alt={lightbox.name}
            className="max-h-[80vh] max-w-full rounded-lg object-contain shadow-2xl"
            onClick={e => e.stopPropagation()}
          />
          <div className="mt-3 max-w-md truncate text-xs text-white/80">{lightbox.name}</div>
        </div>
      )}

      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-[#e4e5e9] bg-[#f5f6f8]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <button onClick={back} className="flex items-center gap-3 text-left group">
            <div className="app-icon-tile h-9 w-9">
              <ArrowDownToLine size={18} strokeWidth={2.2} />
            </div>
            <div>
              <span className="block text-sm font-semibold tracking-tight text-[#1b1c1e]">文件驿站</span>
              <span className="block text-[11px] text-[#8a8b90] -mt-0.5">即时文件分享</span>
            </div>
          </button>
        </div>
      </header>

      {/* Main Container */}
      <main className="mx-auto max-w-5xl flex-1 px-4 py-6 sm:px-6 sm:py-8 w-full">
        {/* Header Breadcrumbs / Title */}
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-[#e4e5e9] pb-5">
          <div>
            {selected ? (
              <div className="flex items-center gap-2 text-xs">
                <button
                  className="btn btn-secondary px-2 py-1 h-7 text-xs text-[#8a8b90] hover:text-[#1b1c1e]"
                  onClick={back}
                >
                  <ArrowLeft size={13} />
                  <span>全部分享</span>
                </button>
                <span className="text-[#d4d5da]">/</span>
                <span className="font-semibold text-[#1b1c1e] truncate max-w-[200px] sm:max-w-md">
                  {selected.name}
                </span>
                {parts.map((p, i) => (
                  <React.Fragment key={i}>
                    <span className="text-[#d4d5da]">/</span>
                    <button
                      className="text-[#8a8b90] hover:text-[#1b1c1e]"
                      onClick={() => browse(parts.slice(0, i + 1))}
                    >
                      {p}
                    </button>
                  </React.Fragment>
                ))}
              </div>
            ) : (
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-lg font-semibold tracking-tight text-[#1b1c1e]">已分享的项目</h1>
                  <span className="keycap">{shown.length}</span>
                </div>
              </div>
            )}
          </div>

          {/* List Search and View Toggle (Only shown when on root overview) */}
          {!selected && (
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <div className="relative flex-1 sm:w-64">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#b0b1b6]" />
                <input
                  ref={searchInputRef}
                  type="text"
                  placeholder="搜索分享项目..."
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  className="raycast-input pl-8 pr-7 py-1 h-8 text-xs"
                />
                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 keycap">/</span>
              </div>

              <div className="flex items-center rounded-lg border border-[#e4e5e9] bg-white p-0.5">
                <button
                  type="button"
                  title="网格视图"
                  onClick={() => changeViewMode('grid')}
                  className={`flex h-7 w-7 items-center justify-center rounded transition ${
                    viewMode === 'grid' ? 'bg-[#ececf0] text-[#1b1c1e] shadow-sm' : 'text-[#b0b1b6] hover:text-[#1b1c1e]'
                  }`}
                >
                  <LayoutGrid size={14} />
                </button>
                <button
                  type="button"
                  title="列表视图"
                  onClick={() => changeViewMode('list')}
                  className={`flex h-7 w-7 items-center justify-center rounded transition ${
                    viewMode === 'list' ? 'bg-[#ececf0] text-[#1b1c1e] shadow-sm' : 'text-[#b0b1b6] hover:text-[#1b1c1e]'
                  }`}
                >
                  <List size={14} />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Global Error Banner */}
        {error && (
          <div
            role="alert"
            className="mb-5 flex items-center justify-between rounded-lg border border-[#dc2626]/30 bg-[#dc2626]/10 px-4 py-2.5 text-xs text-[#dc2626]"
          >
            <div className="flex items-center gap-2">
              <ShieldAlert size={14} />
              <span>{error}</span>
            </div>
            <button onClick={() => setError('')} className="hover:text-[#1b1c1e]">
              <X size={13} />
            </button>
          </div>
        )}

        {/* Selected Item View Modes */}
        {selected ? (
          <div>
            {/* 1. Text Viewer */}
            {selected.type === 'text' && (
              <section className="raycast-card overflow-hidden">
                <div className="flex items-center justify-between border-b border-[#e4e5e9] bg-[#f9fafb] px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <div className="app-icon-tile h-7 w-7 bg-[#7c5cfc]/10 text-[#7c5cfc] border-none">
                      <FileText size={15} />
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-[#1b1c1e]">{selected.name}</div>
                      <div className="text-[11px] text-[#8a8b90]">{text.length} 字符</div>
                    </div>
                  </div>

                  <button
                    className="btn btn-primary text-xs h-7 px-3"
                    onClick={async () => {
                      await navigator.clipboard.writeText(text)
                      showToast('文本已复制到剪贴板')
                    }}
                  >
                    <Copy size={13} />
                    <span>复制文本</span>
                  </button>
                </div>

                <div className="p-4 sm:p-5">
                  <pre className="raycast-card-elevated whitespace-pre-wrap break-words rounded-lg p-4 font-mono text-xs leading-relaxed text-[#1b1c1e] max-h-[60vh] overflow-y-auto select-all">
                    {text || '（空文本内容）'}
                  </pre>
                </div>
              </section>
            )}

            {/* 2. File Download Card */}
            {selected.type === 'file' && (
              <section className="raycast-card relative overflow-hidden p-8 text-center sm:p-12">
                <div className="raycast-hero-stripe" />
                <div className="app-icon-tile mx-auto mb-4 h-16 w-16 bg-[#2f81f7]/10 text-[#2f81f7] border-[#e4e5e9]">
                  <File size={32} />
                </div>

                <h2 className="break-all text-base font-semibold text-[#1b1c1e] max-w-lg mx-auto">
                  {selected.name}
                </h2>

                <div className="mt-2 flex items-center justify-center gap-2 text-xs text-[#8a8b90]">
                  <span>{size(selected.size)}</span>
                  {selected.status !== 'active' && (
                    <span className="badge-red-soft text-[10px]">源文件已失效</span>
                  )}
                </div>

                <div className="mt-6 flex justify-center gap-3">
                  <button
                    className="btn btn-primary px-5 py-2 h-9 text-xs font-semibold"
                    onClick={() => downloadFile(contentUrl(selected.id, 'download'), selected.name)}
                  >
                    <Download size={14} />
                    <span>立即下载</span>
                  </button>
                </div>
              </section>
            )}

            {/* 3. Directory Browser */}
            {selected.type === 'directory' && (
              <section className="raycast-card overflow-hidden">
                <div className="border-b border-[#e4e5e9] bg-[#f9fafb] px-4 py-2.5 text-xs text-[#8a8b90] flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="truncate">当前路径: ~/{[selected.name, ...parts].join('/')}</span>
                    <span className="shrink-0">{entries.length} 个子项</span>
                  </div>
                  <button
                    className="btn btn-secondary h-7 text-xs shrink-0"
                    onClick={() => window.location.assign(contentUrl(selected.id, 'archive', parts))}
                  >
                    <Download size={13} />
                    <span>打包下载 ZIP</span>
                  </button>
                </div>

                {entries.length ? (
                  <div className="divide-y divide-[#e4e5e9]">
                    {entries.map(entry => {
                      const isDir = entry.type === 'directory'
                      const next = [...parts, entry.name]
                      const isImage = !isDir && isImageName(entry.name)
                      const viewUrl = isImage ? contentUrl(selected.id, 'view', next) : ''
                      return (
                        <div
                          key={entry.name}
                          onClick={isImage ? () => setLightbox({ name: entry.name, url: viewUrl }) : undefined}
                          className={`group flex items-center gap-3 px-4 py-3 transition hover:bg-[#f5f6f8] ${
                            isImage ? 'cursor-pointer' : ''
                          }`}
                        >
                          {isImage ? (
                            <img
                              src={viewUrl}
                              alt={entry.name}
                              className="h-8 w-8 shrink-0 rounded border border-[#e4e5e9] object-cover"
                            />
                          ) : (
                            <div
                              className={`app-icon-tile h-8 w-8 ${
                                isDir ? 'bg-[#d97706]/10 text-[#d97706]' : 'bg-[#2f81f7]/10 text-[#2f81f7]'
                              } border-none`}
                            >
                              {isDir ? <Folder size={16} /> : <File size={16} />}
                            </div>
                          )}

                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-semibold text-[#1b1c1e]">
                              {entry.name}
                            </div>
                            <div className="mt-0.5 text-[11px] text-[#8a8b90]">
                              {isDir ? '目录' : size(entry.size)}
                            </div>
                          </div>

                          {isDir ? (
                            <button
                              className="btn btn-secondary px-2.5 py-1 h-7 text-xs"
                              onClick={() => browse(next)}
                            >
                              <span>打开</span>
                              <ArrowRight size={13} />
                            </button>
                          ) : (
                            <button
                              className="btn btn-ghost px-2.5 py-1 h-7 text-xs text-[#8a8b90] hover:text-[#1b1c1e]"
                              onClick={e => {
                                e.stopPropagation()
                                downloadFile(contentUrl(selected.id, 'download', next), entry.name)
                              }}
                            >
                              <Download size={13} />
                              <span>下载</span>
                            </button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <div className="p-12 text-center text-xs text-[#8a8b90]">此文件夹为空</div>
                )}
              </section>
            )}
          </div>
        ) : (
          /* Root Overview: Grid or List View */
          <div>
            {shown.length === 0 ? (
              <div className="raycast-card p-12 text-center">
                <div className="app-icon-tile mx-auto mb-3 h-12 w-12 bg-[#f0f1f3] text-[#8a8b90]">
                  <HardDrive size={22} />
                </div>
                <h3 className="text-sm font-medium text-[#1b1c1e]">
                  {query ? '没有找到匹配的分享项目' : '暂时没有分享内容'}
                </h3>
                <p className="mt-1 text-xs text-[#8a8b90]">
                  {query ? '请检查搜索关键词' : '分享者尚未添加项目'}
                </p>
              </div>
            ) : viewMode === 'grid' ? (
              /* Cards Grid */
              <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                {shown.map(item => {
                  const Icon = item.type === 'text' ? FileText : item.type === 'directory' ? Folder : File
                  const isFile = item.type === 'file'
                  const isDir = item.type === 'directory'
                  const colorClass = isDir
                    ? 'text-[#d97706] bg-[#d97706]/10'
                    : item.type === 'text'
                    ? 'text-[#7c5cfc] bg-[#7c5cfc]/10'
                    : 'text-[#2f81f7] bg-[#2f81f7]/10'

                  return (
                    <div
                      key={item.id}
                      onClick={() => open(item)}
                      className="raycast-card group flex flex-col justify-between p-4 cursor-pointer transition hover:border-[#c9cad1] hover:bg-[#f5f6f8]"
                    >
                      <div>
                        <div className="mb-3 flex items-center justify-between">
                          <div className={`app-icon-tile h-10 w-10 ${colorClass} border-transparent`}>
                            <Icon size={20} />
                          </div>

                          <span className="badge-neutral text-[10px]">
                            {isDir ? '文件夹' : item.type === 'text' ? '文本' : '文件'}
                          </span>
                        </div>

                        <div
                          className="truncate text-xs font-semibold text-[#1b1c1e]"
                          title={item.name}
                        >
                          {item.name}
                        </div>

                        {item.type === 'text' && item.preview && (
                          <div className="mt-0.5 truncate text-[11px] text-[#8a8b90]" title={item.preview}>
                            {item.preview}
                          </div>
                        )}

                        <div className="mt-1.5 flex items-center gap-2 text-[11px] text-[#8a8b90]">
                          <span>{size(item.size)}</span>
                          {item.status !== 'active' && (
                            <span className="badge-red-soft text-[10px] py-0">失效</span>
                          )}
                        </div>
                      </div>

                      <div className="mt-4 pt-3 border-t border-[#e4e5e9] flex items-center justify-between">
                        <span className="text-[11px] text-[#b0b1b6]">
                          {new Date(item.createdAt).toLocaleDateString('zh-CN')}
                        </span>

                        {isFile && item.status === 'active' ? (
                          <button
                            className="btn btn-secondary px-2.5 py-1 h-7 text-xs"
                            onClick={e => {
                              e.stopPropagation()
                              downloadFile(contentUrl(item.id, 'download'), item.name)
                            }}
                          >
                            <Download size={12} />
                            <span>下载</span>
                          </button>
                        ) : (
                          <span className="text-xs text-[#8a8b90] flex items-center gap-1 group-hover:text-[#1b1c1e]">
                            <span>打开</span>
                            <ArrowRight size={12} />
                          </span>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              /* Command Palette Row List */
              <div className="raycast-card overflow-hidden divide-y divide-[#e4e5e9]">
                {shown.map(item => {
                  const Icon = item.type === 'text' ? FileText : item.type === 'directory' ? Folder : File
                  const isFile = item.type === 'file'
                  const isDir = item.type === 'directory'
                  const colorClass = isDir
                    ? 'text-[#d97706] bg-[#d97706]/10'
                    : item.type === 'text'
                    ? 'text-[#7c5cfc] bg-[#7c5cfc]/10'
                    : 'text-[#2f81f7] bg-[#2f81f7]/10'

                  return (
                    <div
                      key={item.id}
                      onClick={() => open(item)}
                      className="group flex cursor-pointer items-center justify-between gap-3 px-4 py-3 transition hover:bg-[#f5f6f8]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div className={`app-icon-tile h-8 w-8 ${colorClass} border-transparent`}>
                          <Icon size={16} />
                        </div>
                        <div className="min-w-0">
                          <div
                            className="truncate text-xs font-semibold text-[#1b1c1e]"
                            title={item.name}
                          >
                            {item.name}
                          </div>
                          {item.type === 'text' && item.preview && (
                            <div className="mt-0.5 truncate text-[11px] text-[#8a8b90]" title={item.preview}>
                              {item.preview}
                            </div>
                          )}
                          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[#8a8b90]">
                            <span>{isDir ? '文件夹' : item.type === 'text' ? '文本' : '文件'}</span>
                            <span className="text-[#d4d5da]">·</span>
                            <span>{size(item.size)}</span>
                            {item.status !== 'active' && (
                              <span className="badge-red-soft text-[10px] py-0">源文件已失效</span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {isFile && item.status === 'active' && (
                          <button
                            className="btn btn-secondary px-2.5 py-1 h-7 text-xs"
                            onClick={e => {
                              e.stopPropagation()
                              downloadFile(contentUrl(item.id, 'download'), item.name)
                            }}
                          >
                            <Download size={13} />
                            <span>下载</span>
                          </button>
                        )}
                        {isDir && (
                          <span className="text-[#b0b1b6] group-hover:text-[#1b1c1e]">
                            <ArrowRight size={15} />
                          </span>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {/* Visitor Upload Dropzone (When enabled) */}
        {allowUpload && (
          <section className="raycast-card mt-8 p-5 border border-[#e4e5e9]">
            <div className="mb-4 flex items-center gap-2">
              <UploadCloud size={16} className="text-[#16a34a]" />
              <h3 className="text-xs font-semibold text-[#1b1c1e]">上传文件</h3>
            </div>

            <div
              onDragOver={e => {
                e.preventDefault()
                setIsDragging(true)
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={e => {
                e.preventDefault()
                setIsDragging(false)
                uploadFiles(e.dataTransfer.files)
              }}
              className={`rounded-lg border border-dashed p-6 text-center transition ${
                isDragging
                  ? 'border-[#1b1c1e] bg-[#ececf0]'
                  : 'border-[#e4e5e9] bg-[#f9fafb] hover:border-[#c9cad1]'
              }`}
            >
              <UploadCloud size={24} className="mx-auto mb-2 text-[#8a8b90]" />
              <p className="text-xs text-[#1b1c1e]">拖放文件到此处，或点击选取</p>
              <input
                ref={inputRef}
                type="file"
                multiple
                className="mt-3 text-xs text-[#8a8b90] file:mr-3 file:rounded-md file:border-0 file:bg-[#1b1c1e] file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white hover:file:bg-[#3a3b3e] cursor-pointer"
                onChange={e => uploadFiles(e.target.files)}
              />
            </div>

            {upload && (
              <div className="mt-4 rounded border border-[#e4e5e9] bg-[#f9fafb] p-3 text-xs">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="truncate text-[#1b1c1e]">
                    {upload.done && <CheckCircle2 size={13} className="mr-1 inline text-[#16a34a]" />}
                    {upload.name}
                  </span>
                  <span className="font-mono text-[#8a8b90]">{upload.progress}%</span>
                </div>
                <div className="h-1 overflow-hidden rounded-full bg-[#ececf0]">
                  <div
                    className="h-full rounded-full bg-[#16a34a] transition-all"
                    style={{ width: `${upload.progress}%` }}
                  />
                </div>
              </div>
            )}
          </section>
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-[#e4e5e9] py-6 text-center text-[11px] text-[#b0b1b6]">
        文件驿站
      </footer>
    </div>
  )
}

createRoot(document.getElementById('root')).render(<App />)
