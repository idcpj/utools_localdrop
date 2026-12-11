import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QRCodeSVG } from 'qrcode.react'
import {
  ArrowDownToLine,
  Check,
  ChevronDown,
  Copy,
  File,
  FileText,
  Folder,
  FolderOpen,
  Globe2,
  HardDrive,
  Pause,
  Play,
  QrCode,
  Search,
  Settings2,
  Trash2,
  Wifi,
  X,
} from 'lucide-react'
import '../styles.css'

const mockApi = {
  snapshot: async () => ({
    running: true,
    settings: { ip: '192.168.1.108', port: 53317, autoStart: true, allowUpload: true },
    addresses: [
      { name: 'Wi-Fi', address: '192.168.1.108' },
      { name: 'Ethernet', address: '10.0.0.12' },
    ],
    url: 'http://192.168.1.108:53317',
    uploadsDir: 'C:\\Users\\demo\\AppData\\Roaming\\uTools\\QuickBridge\\quickbridge\\uploads',
    shares: [
      { id: '1', name: 'Design_System_Spec.pdf', type: 'file', size: 14200000, createdAt: Date.now() - 3600000, status: 'active' },
      { id: '2', name: 'UI_Icons_Export', type: 'directory', size: 48600000, createdAt: Date.now() - 10800000, status: 'active' },
      { id: '3', name: 'Production_Env_Config', type: 'text', size: 840, createdAt: Date.now() - 86400000, status: 'active', preview: '生产环境配置清单：数据库主机 10.0.0.12，Redis 端口 6379，关闭调试模式……' },
    ],
    tunnel: { running: false, starting: false, url: '', error: null, statusText: null, progress: 0 },
  }),
  pending: () => null,
  onPending: () => () => {},
  consumePending: () => {},
  start: async () => {},
  stop: async () => {},
  updateSettings: async patch => patch,
  addPaths: async () => {},
  remove: () => {},
  clear: () => {},
  listUploads: async () => ({ dir: 'C:\\Users\\demo\\AppData\\Roaming\\uTools\\QuickBridge\\quickbridge\\uploads', files: [] }),
  deleteUpload: async () => {},
  openUploadsDir: () => {},
  copy: async val => (navigator.clipboard?.writeText ? navigator.clipboard.writeText(val) : null),
  startTunnel: async () => {},
  stopTunnel: async () => {},
  pickTunnelBinary: async () => ({}),
  clearTunnelBinary: async () => ({}),
}

const api = window.quickBridge || mockApi
const formatSize = n => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n || 0} B`)
const typeIcon = { text: FileText, file: File, directory: Folder }
const typeLabel = { text: '文本', file: '文件', directory: '文件夹' }

function App() {
  const [data, setData] = useState(null)
  const [pending, setPending] = useState(null)
  const [notice, setNotice] = useState('')
  const [toast, setToast] = useState('')
  const toastTimer = useRef(null)
  const [busy, setBusy] = useState(false)
  const [qr, setQr] = useState(null)
  const [config, setConfig] = useState(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [inbox, setInbox] = useState(null)

  async function refresh() {
    setData(await api.snapshot())
  }

  useEffect(() => {
    refresh().catch(error => setNotice(error.message))
    setPending(api.pending())
    const off = api.onPending(value => {
      setPending(value)
      if (value?.type === 'files' && value.status === 'done') refresh().catch(() => {})
    })
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return
      refresh().catch(() => {})
    }, 5000)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh().catch(() => {})
    }
    document.addEventListener('visibilitychange', onVisibility)
    if (api.startError) setNotice(api.startError)
    return () => {
      off()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  useEffect(() => {
    if (data?.tunnel?.starting) {
      const timer = setInterval(() => refresh().catch(() => {}), 800)
      return () => clearInterval(timer)
    }
  }, [data?.tunnel?.starting])

  useEffect(() => {
    if (data && !config) setConfig({ ip: data.settings.ip, port: data.settings.port })
  }, [data])

  useEffect(() => {
    if (!settingsOpen) return
    setInbox(null)
    api.listUploads().then(setInbox).catch(() => setInbox({ dir: data?.uploadsDir || '', files: [] }))
  }, [settingsOpen])

  // ESC to close modals
  useEffect(() => {
    const handleKeyDown = e => {
      if (e.key === 'Escape') {
        if (qr) setQr(null)
        else if (settingsOpen) setSettingsOpen(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [qr, settingsOpen])

  async function action(work, message) {
    setBusy(true)
    setNotice('')
    try {
      const result = await work()
      setData(result?.settings ? result : await api.snapshot())
      if (message) showToast(message)
    } catch (error) {
      setNotice(error.message || '操作失败')
    } finally {
      setBusy(false)
    }
  }

  const showToast = msg => {
    setToast(msg)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 2400)
  }

  const copy = async value => {
    try {
      await Promise.resolve(api.copy(value))
      showToast('链接已复制到剪贴板')
    } catch (error) {
      showToast(error.message || '复制失败')
    }
  }

  const shareBaseUrl = data?.tunnel?.url || data?.url
  const itemUrl = item =>
    item.type === 'file'
      ? `${shareBaseUrl}/api/shares/${encodeURIComponent(item.id)}/download/${encodeURIComponent(item.name)}`
      : `${shareBaseUrl}/?share=${encodeURIComponent(item.id)}`

  const saveConfig = () => action(() => api.updateSettings({ ip: config.ip, port: Number(config.port) }), '网络设置已保存')

  const removeUploadFile = async name => {
    await action(() => api.deleteUpload(name), '已删除文件')
    try { setInbox(await api.listUploads()) } catch {}
  }
  const toggleTunnel = () =>
    action(() => (data?.tunnel?.running ? api.stopTunnel() : api.startTunnel()), data?.tunnel?.running ? '公网隧道已关闭' : '公网隧道已开启')

  const isTunnelActive = !!(data?.tunnel?.running && data?.tunnel?.url)
  const isTunnelStarting = !!data?.tunnel?.starting

  const filteredShares = data?.shares?.filter(item => item.name.toLowerCase().includes(searchQuery.toLowerCase()) || (item.preview || '').toLowerCase().includes(searchQuery.toLowerCase())) || []

  return (
    <div className="min-h-screen bg-[#f5f6f8] text-[#1b1c1e] selection:bg-black/10 selection:text-[#1b1c1e] font-sans">
      {/* Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2.5 rounded-lg border border-[#e4e5e9] bg-white/95 px-4 py-2.5 text-xs font-medium text-[#1b1c1e] shadow-lg backdrop-blur-md animate-in fade-in slide-in-from-bottom-2 duration-200"
        >
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#16a34a]/15 text-[#16a34a]">
            <Check size={11} strokeWidth={3} />
          </span>
          <span>{toast}</span>
        </div>
      )}

      <div className="mx-auto max-w-4xl px-4 py-6 md:px-6 md:py-8">
        {/* Header */}
        <header className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-[#e4e5e9] pb-5">
          <div className="flex items-center gap-3">
            <div className="app-icon-tile h-10 w-10 text-[#1b1c1e]">
              <ArrowDownToLine size={20} strokeWidth={2.2} />
            </div>
            <h1 className="text-base font-semibold tracking-tight text-[#1b1c1e]">文件驿站</h1>
          </div>

          <div className="flex items-center gap-2">
            {data?.running ? (
              <span className="badge-green-soft">
                <span className="h-1.5 w-1.5 rounded-full bg-[#16a34a] animate-pulse" />
                运行中
              </span>
            ) : (
              <span className="badge-neutral">
                <span className="h-1.5 w-1.5 rounded-full bg-[#b0b1b6]" />
                已停止
              </span>
            )}

            <button
              title="偏好设置"
              onClick={() => setSettingsOpen(true)}
              className="btn btn-secondary px-3 py-1.5 h-8 text-xs ml-1"
            >
              <Settings2 size={14} />
              <span>设置</span>
            </button>
          </div>
        </header>

        {/* Notice */}
        {notice && (
          <div
            role="status"
            className="mb-5 flex items-center justify-between gap-3 rounded-lg border border-[#dc2626]/30 bg-[#dc2626]/5 px-4 py-3 text-xs text-[#dc2626]"
          >
            <span>{notice}</span>
            <button onClick={() => setNotice('')} className="text-[#dc2626]/70 hover:text-[#dc2626]">
              <X size={14} />
            </button>
          </div>
        )}

        {/* Pending banner */}
        {pending && (
          <div
            className={`raycast-card mb-6 flex flex-wrap items-center justify-between gap-3 p-3.5 ${
              pending.status === 'error' ? 'border-[#dc2626]/30 bg-[#dc2626]/5 text-[#dc2626]' : ''
            }`}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              {pending.status !== 'error' && (
                pending.type === 'files'
                  ? <Folder size={15} className="flex-shrink-0 text-[#8a8b90]" />
                  : <FileText size={15} className="flex-shrink-0 text-[#8a8b90]" />
              )}
              <span className="truncate text-xs font-medium">
                {pending.status === 'processing'
                  ? '正在导入…'
                  : pending.status === 'error'
                    ? (pending.error || '导入失败')
                    : pending.type === 'files'
                      ? `已添加 ${pending.added?.length ?? pending.paths?.length ?? 0} 个项目到分享列表`
                      : '文本已加入分享列表'}
              </span>
            </div>
            <button className="btn btn-ghost text-xs px-2.5 py-1.5 h-7" onClick={() => api.consumePending()}>
              <X size={13} />
              <span>忽略</span>
            </button>
          </div>
        )}

        {/* Hero: service + tunnel controls + share URL */}
        <section className="raycast-card relative mb-7 p-6">
          <div className="raycast-hero-stripe" />
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-semibold tracking-wider uppercase text-[#8a8b90]">
                  {isTunnelActive ? '公网访问通道' : '局域网访问通道'}
                </span>
                {isTunnelActive ? (
                  <span className="badge-info-soft">
                    <Globe2 size={11} /> Cloudflare Quick Tunnel
                  </span>
                ) : (
                  <span className="badge-neutral">
                    <Wifi size={11} /> 本地局域网
                  </span>
                )}
              </div>

              {/* Unified toolbar: 服务启停 + 公网隧道 */}
              <div className="flex items-center gap-0.5 rounded-lg border border-[#e4e5e9] bg-white p-0.5 shadow-sm">
                <button
                  onClick={() => action(() => (data?.running ? api.stop() : api.start()), data?.running ? '服务已停止' : '服务已启动')}
                  disabled={busy}
                  className={`flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition ${
                    data?.running ? 'text-[#dc2626] hover:bg-[#dc2626]/10' : 'bg-[#1b1c1e] text-white hover:bg-black'
                  }`}
                >
                  {data?.running ? <Pause size={13} /> : <Play size={13} />}
                  <span>{data?.running ? '停止服务' : '启动服务'}</span>
                </button>

                <div className="mx-0.5 h-4 w-px bg-[#e4e5e9]" />

                <button
                  onClick={toggleTunnel}
                  disabled={busy || isTunnelStarting}
                  className={`flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition ${
                    isTunnelActive
                      ? 'bg-[#2f81f7]/10 text-[#2f81f7]'
                      : data?.tunnel?.running
                        ? 'text-[#dc2626] hover:bg-[#dc2626]/10'
                        : 'text-[#1b1c1e] hover:bg-[#f5f6f8]'
                  }`}
                >
                  <Globe2 size={13} />
                  {isTunnelStarting
                    ? '连接中…'
                    : data?.tunnel?.running ? '关闭公网' : '开启公网'}
                </button>
              </div>
            </div>

            {/* URL display box with embedded ghost actions */}
            <div className="flex items-center justify-between gap-3 rounded-lg border border-[#e4e5e9] bg-[#f9fafb] py-2 pl-3.5 pr-2">
              <div className="min-w-0 flex-1">
                <div className="truncate select-all font-mono text-sm font-medium text-[#1b1c1e] md:text-base">
                  {isTunnelActive
                    ? data.tunnel.url
                    : isTunnelStarting
                      ? (data?.tunnel?.statusText || '正在分配临时公网域名…')
                      : (data?.url || '服务未启动')}
                </div>
              </div>

              <div className="flex flex-shrink-0 items-center gap-0.5">
                <button
                  disabled={!shareBaseUrl}
                  onClick={() => copy(shareBaseUrl)}
                  title="复制完整分享链接"
                  className="rounded-md p-1.5 text-[#8a8b90] transition hover:bg-[#ececf0] hover:text-[#1b1c1e] disabled:opacity-40 disabled:hover:bg-transparent"
                >
                  <Copy size={15} />
                </button>
                <button
                  disabled={!shareBaseUrl}
                  onClick={() =>
                    setQr({
                      url: shareBaseUrl,
                      title: isTunnelActive ? '扫码访问公网分享空间' : '扫码访问局域网分享空间',
                    })
                  }
                  title="显示访问二维码"
                  className="rounded-md p-1.5 text-[#8a8b90] transition hover:bg-[#ececf0] hover:text-[#1b1c1e] disabled:opacity-40 disabled:hover:bg-transparent"
                >
                  <QrCode size={15} />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-[#8a8b90]">
              {isTunnelActive ? (
                <div className="flex items-center gap-2">
                  <span>LAN: {data.url}</span>
                  <button onClick={() => copy(data.url)} className="text-[#1b1c1e] hover:underline">
                    复制
                  </button>
                </div>
              ) : isTunnelStarting ? (
                <span>{data?.tunnel?.statusText || '正在分配临时公网域名…'}</span>
              ) : data?.running ? (
                <span>同一 Wi-Fi 下的手机、平板、电脑可直接打开</span>
              ) : (
                <span>启动后，同一 Wi-Fi 下的设备即可打开此地址</span>
              )}
            </div>
          </div>
        </section>

        {/* Shares list */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-[#1b1c1e]">分享项目 ({data?.shares?.length || 0})</h2>

          <div className="flex items-center gap-2">
            {(data?.shares?.length || 0) > 3 && (
              <div className="relative">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#b0b1b6]" />
                <input
                  type="text"
                  placeholder="过滤项目..."
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  className="raycast-input h-7 w-36 py-1 pl-8 text-xs sm:w-48"
                />
              </div>
            )}

            {!!data?.shares?.length && (
              <button
                className="btn btn-ghost h-7 px-2.5 py-1.5 text-xs hover:text-[#dc2626]"
                onClick={() => {
                  if (window.confirm(`确定清空全部 ${data.shares.length} 个分享项吗？`)) {
                    action(() => api.clear(), '列表已清空')
                  }
                }}
              >
                <Trash2 size={13} />
                <span>清空</span>
              </button>
            )}
          </div>
        </div>

        <section className="raycast-card overflow-hidden">
          {filteredShares.length > 0 ? (
            <div className="divide-y divide-[#e4e5e9]">
              {filteredShares.map(item => {
                const Icon = typeIcon[item.type] || File
                const iconColor =
                  item.type === 'directory'
                    ? 'bg-[#d97706]/10 text-[#d97706]'
                    : item.type === 'text'
                      ? 'bg-[#7c5cfc]/10 text-[#7c5cfc]'
                      : 'bg-[#2f81f7]/10 text-[#2f81f7]'

                return (
                  <div key={item.id} className="flex items-center gap-3 px-4 py-3 transition hover:bg-[#f5f6f8]">
                    <div className={`app-icon-tile h-9 w-9 border-transparent ${iconColor}`}>
                      <Icon size={17} />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-xs font-semibold text-[#1b1c1e]" title={item.name}>
                          {item.name}
                        </span>
                        {item.fromUpload && (
                          <span className="badge-info-soft py-0.5 text-[10px]">访客上传</span>
                        )}
                        {item.status !== 'active' && (
                          <span className="badge-red-soft py-0.5 text-[10px]">源文件缺失</span>
                        )}
                      </div>

                      {item.type === 'text' && item.preview && (
                        <div className="mt-0.5 truncate text-[11px] text-[#8a8b90]" title={item.preview}>
                          {item.preview}
                        </div>
                      )}

                      <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-[#8a8b90]">
                        <span>{typeLabel[item.type]}</span>
                        <span className="text-[#d4d5da]">·</span>
                        <span>{formatSize(item.size)}</span>
                        <span className="text-[#d4d5da]">·</span>
                        <span>{new Date(item.createdAt).toLocaleDateString('zh-CN')}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        title={item.type === 'file' ? '复制直接下载链接' : '复制项目访问链接'}
                        disabled={!shareBaseUrl}
                        className="btn btn-ghost h-7 px-2 py-1 text-xs"
                        onClick={() => copy(itemUrl(item))}
                      >
                        <Copy size={13} />
                        <span className="hidden text-[11px] sm:inline">复制</span>
                      </button>

                      <button
                        title="查看二维码"
                        disabled={!shareBaseUrl}
                        className="btn btn-ghost h-7 px-2 py-1 text-xs"
                        onClick={() =>
                          setQr({
                            url: itemUrl(item),
                            title: item.type === 'file' ? `扫码下载: ${item.name}` : `扫码访问: ${item.name}`,
                          })
                        }
                      >
                        <QrCode size={13} />
                      </button>

                      <button
                        title="删除分享"
                        className="btn btn-danger-ghost h-7 px-2 py-1 text-xs"
                        onClick={() => action(() => api.remove(item.id), '已删除分享项')}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center px-4 py-16 text-center">
              <div className="app-icon-tile mb-3 h-12 w-12 text-[#b0b1b6]">
                <HardDrive size={22} />
              </div>
              <h3 className="text-sm font-medium text-[#1b1c1e]">
                {searchQuery ? '没有找到符合条件的项目' : '暂无分享项目'}
              </h3>
              <p className="mt-1 max-w-xs text-xs text-[#8a8b90]">
                {searchQuery ? '请尝试不同的关键词' : '在 uTools 中选中文件、文件夹或文本，即可自动加入列表'}
              </p>
            </div>
          )}
        </section>
      </div>

      {/* Settings modal */}
      {settingsOpen && data && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm animate-in fade-in duration-150"
          onClick={() => setSettingsOpen(false)}
        >
          <div
            className="raycast-card max-h-[88vh] w-full max-w-lg overflow-y-auto bg-white p-5 shadow-raycast-modal"
            onClick={e => e.stopPropagation()}
          >
            <div className="mb-5 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#1b1c1e]">偏好设置</h2>
              <div className="flex items-center gap-2">
                <span className="keycap">ESC</span>
                <button
                  className="btn btn-ghost px-1.5 py-1"
                  title="关闭"
                  onClick={() => setSettingsOpen(false)}
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            <div className="space-y-5">
              {/* Network */}
              <section>
                <div className="mb-3 flex items-center gap-2 text-xs font-semibold text-[#1b1c1e]">
                  <Wifi size={13} className="text-[#2f81f7]" />
                  <span>网络</span>
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="text-[11px] font-medium text-[#8a8b90]">监听 IP 地址</label>
                    <div className="relative mt-1">
                      <select
                        className="h-9 w-full appearance-none rounded-lg border border-[#d8d9de] bg-white pl-3 pr-8 text-sm text-[#1b1c1e] outline-none transition focus:border-[#1b1c1e] focus:shadow-[0_0_0_1px_rgba(27,28,30,0.18)]"
                        value={config?.ip || ''}
                        onChange={e => setConfig({ ...config, ip: e.target.value })}
                      >
                        <option value="127.0.0.1">127.0.0.1 · 仅本机</option>
                        {data.addresses.map(x => (
                          <option key={`${x.name}-${x.address}`} value={x.address}>
                            {x.address} · {x.name}
                          </option>
                        ))}
                      </select>
                      <ChevronDown size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8a8b90]" />
                    </div>
                  </div>

                  <div>
                    <label className="text-[11px] font-medium text-[#8a8b90]">服务端口</label>
                    <input
                      className="mt-1 h-9 w-full rounded-lg border border-[#d8d9de] bg-white px-3 text-sm text-[#1b1c1e] outline-none transition focus:border-[#1b1c1e] focus:shadow-[0_0_0_1px_rgba(27,28,30,0.18)]"
                      type="number"
                      min="1024"
                      max="65535"
                      value={config?.port || ''}
                      onChange={e => setConfig({ ...config, port: e.target.value })}
                    />
                  </div>

                  <div className="flex justify-end pt-1">
                    <button
                      className="btn btn-secondary h-8 text-xs"
                      disabled={busy || !config}
                      onClick={saveConfig}
                    >
                      <span>保存网络设置</span>
                    </button>
                  </div>
                </div>
              </section>

              {/* Public tunnel (user-provided cloudflared binary) */}
              <section className="border-t border-[#e4e5e9] pt-5">
                <div className="mb-3 flex items-center gap-2 text-xs font-semibold text-[#1b1c1e]">
                  <Globe2 size={13} className="text-[#2f81f7]" />
                  <span>公网隧道（cloudflared）</span>
                </div>

                <div className="space-y-3">
                  <p className="text-[11px] leading-relaxed text-[#8a8b90]">
                    用于异地临时分享。本插件不会自动下载任何外部程序，请先从 Cloudflare 官方下载 cloudflared 并解压，再在此选择该可执行文件。macOS 首次运行需在系统设置中允许其打开。
                  </p>

                  <div
                    className="truncate rounded-lg border border-[#e4e5e9] bg-[#f9fafb] px-3 py-2 font-mono text-[11px] text-[#8a8b90]"
                    title={data?.settings?.tunnelBinary || ''}
                  >
                    {data?.settings?.tunnelBinary || '未配置（开启公网隧道前需先选择 cloudflared 程序）'}
                  </div>

                  <div className="flex flex-wrap justify-end gap-2">
                    <button
                      className="btn btn-ghost h-8 text-xs"
                      onClick={() => action(() => api.openUrl('https://github.com/cloudflare/cloudflared/releases'))}
                    >
                      下载 cloudflared
                    </button>
                    {data?.settings?.tunnelBinary && (
                      <button
                        className="btn btn-ghost h-8 text-xs hover:text-[#dc2626]"
                        onClick={() => action(() => api.clearTunnelBinary(), '已清除已选程序')}
                      >
                        清除
                      </button>
                    )}
                    <button
                      className="btn btn-secondary h-8 text-xs"
                      onClick={() => action(() => api.pickTunnelBinary(), '已关联 cloudflared 程序')}
                    >
                      选择程序
                    </button>
                  </div>
                </div>
              </section>

              {/* Toggles */}
              <section className="border-t border-[#e4e5e9] pt-5">
                <div className="mb-3 flex items-center gap-2 text-xs font-semibold text-[#1b1c1e]">
                  <Settings2 size={13} className="text-[#8a8b90]" />
                  <span>开关</span>
                </div>

                <div className="space-y-3">
                  <label className="flex items-center justify-between gap-3 rounded-lg border border-[#e4e5e9] bg-[#f9fafb] p-3.5">
                    <span>
                      <span className="block text-xs font-semibold text-[#1b1c1e]">插件开启时自动启动</span>
                      <span className="mt-0.5 block text-[11px] text-[#8a8b90]">打开插件即自动监听本地网络</span>
                    </span>
                    <input
                      type="checkbox"
                      className="h-4 w-4 cursor-pointer accent-[#1b1c1e]"
                      checked={!!data.settings.autoStart}
                      onChange={e => action(() => api.updateSettings({ autoStart: e.target.checked }))}
                    />
                  </label>

                  <label className="flex items-center justify-between gap-3 rounded-lg border border-[#e4e5e9] bg-[#f9fafb] p-3.5">
                    <span>
                      <span className="block text-xs font-semibold text-[#1b1c1e]">允许访客上传文件</span>
                      <span className="mt-0.5 block text-[11px] text-[#8a8b90]">在下方「收到的文件」中查看与清理</span>
                    </span>
                    <input
                      type="checkbox"
                      className="h-4 w-4 cursor-pointer accent-[#1b1c1e]"
                      checked={!!data.settings.allowUpload}
                      onChange={e => action(() => api.updateSettings({ allowUpload: e.target.checked }))}
                    />
                  </label>
                </div>
              </section>

              {/* Uploads inbox */}
              <section className="border-t border-[#e4e5e9] pt-5">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#1b1c1e]">
                    <FolderOpen size={13} className="text-[#8a8b90]" />
                    <span>收到的文件</span>
                  </div>
                  <button
                    className="btn btn-ghost h-7 px-2.5 py-1.5 text-xs"
                    onClick={() => action(() => api.openUploadsDir())}
                    title="在资源管理器中定位接收目录"
                  >
                    <FolderOpen size={13} />
                    <span>打开接收目录</span>
                  </button>
                </div>

                <div
                  className="truncate rounded-lg border border-[#e4e5e9] bg-[#f9fafb] px-3 py-2 font-mono text-[11px] text-[#8a8b90]"
                  title={data.uploadsDir}
                >
                  {data.uploadsDir}
                </div>

                <div className="mt-2 divide-y divide-[#e4e5e9] overflow-hidden rounded-lg border border-[#e4e5e9]">
                  {inbox === null ? (
                    <div className="px-3 py-4 text-center text-[11px] text-[#8a8b90]">加载中…</div>
                  ) : inbox.files.length === 0 ? (
                    <div className="px-3 py-4 text-center text-[11px] text-[#8a8b90]">还没有收到文件</div>
                  ) : (
                    inbox.files.map(file => (
                      <div key={file.name} className="flex items-center gap-2 px-3 py-2">
                        <File size={13} className="flex-shrink-0 text-[#8a8b90]" />
                        <span className="min-w-0 flex-1 truncate text-xs text-[#1b1c1e]" title={file.name}>
                          {file.name}
                        </span>
                        <span className="text-[11px] text-[#8a8b90]">{formatSize(file.size)}</span>
                        <span className="hidden text-[11px] text-[#b0b1b6] sm:inline">
                          {new Date(file.modifiedAt).toLocaleDateString('zh-CN')}
                        </span>
                        <button
                          title="删除文件（同时移除其公开分享）"
                          className="btn btn-danger-ghost h-6 px-1.5 py-1 text-[10px]"
                          onClick={() => removeUploadFile(file.name)}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </section>
            </div>
          </div>
        </div>
      )}

      {/* QR code modal */}
      {qr && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-md animate-in fade-in duration-150"
          onClick={() => setQr(null)}
        >
          <div
            className="raycast-card relative w-full max-w-sm bg-white p-6 text-center shadow-raycast-modal"
            onClick={e => e.stopPropagation()}
          >
            <div className="raycast-hero-stripe" />
            <div className="mb-4 flex items-center justify-between">
              <div className="max-w-[240px] truncate text-left text-xs font-semibold text-[#1b1c1e]">
                {qr.title}
              </div>
              <span className="keycap">ESC</span>
            </div>

            <div className="mx-auto my-3 flex w-fit items-center justify-center rounded-xl border border-[#e4e5e9] bg-white p-4 shadow-sm">
              <QRCodeSVG value={qr.url} size={200} level="M" />
            </div>

            <div className="mt-4 break-all rounded-lg border border-[#e4e5e9] bg-[#f9fafb] p-2.5 font-mono text-[11px] text-[#8a8b90] select-all">
              {qr.url}
            </div>

            <div className="mt-5 flex gap-2">
              <button className="btn btn-secondary h-9 flex-1 text-xs" onClick={() => copy(qr.url)}>
                <Copy size={13} />
                <span>复制链接</span>
              </button>
              <button className="btn btn-primary h-9 flex-1 text-xs" onClick={() => setQr(null)}>
                完成
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

createRoot(document.getElementById('root')).render(<App />)
