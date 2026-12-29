/**
 * Web plugin-details page for @chuikingshek/dsh-sandbox-mxc.
 *
 * This browser bundle only registers the plugin-details configuration page. The Host plugin and
 * the sandbox provider do not depend on it, so headless and ACP compositions
 * run without any Web UI services. The page reads the filtered status from
 * the Host route exposed by src/settings-route.js.
 */
window.__ModuleLoader__.load({
  id: '@chuikingshek/dsh-sandbox-mxc',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React
    const NS = 'settings.sandboxMxc'
    const ROUTE = 'api/sandbox-mxc/support-status'
    const TITLE_ID = 'dsh-sandbox-mxc-title'
    const UI_CAPABILITIES = [
      'canBlockClipboardRead',
      'canBlockClipboardWrite',
      'canBlockInputInjection',
      'canBlockInputMethodChanges',
      'canBlockExternalUiObjects',
      'canBlockGlobalUiNamespace',
      'canBlockDesktopSwitching',
      'canBlockLogoffOrShutdown',
      'canBlockSystemParameterChanges',
      'canBlockDisplaySettingsChanges',
    ]
    const OPTIONAL_FIELDS = [
      ['nativeCaptureAvailable', 'nativeCapture'],
      ['baseContainerSupportsDenyPaths', 'denyPaths'],
      ['baseContainerSupportsEnumeratePaths', 'enumeratePaths'],
      ['baseContainerSupportsIdentitylessLoopbackProxy', 'identitylessLoopbackProxy'],
    ]

    const zh = {
      title: '沙箱支持状态',
      description: '在宿主运行 wxc-exec --probe，并展示插件依赖的 ProcessContainer / BaseContainer 能力。',
      refresh: '刷新',
      refreshing: '检查中…',
      loading: '正在检查宿主支持状态…',
      loadError: '无法读取支持状态',
      retry: '重试',
      checkedAt: '检查时间',
      statusSupported: '可用',
      statusUnsupported: '不可用',
      statusError: '检查失败',
      summarySupported: '此 Windows 系统提供了必须的 BaseContainer 能力。',
      summaryUnsupported: '此 Windows 系统未完全提供必须的 BaseContainer 能力。',
      unsupportedHint: '需要 Windows 11 24H2 或更高版本，并安装 2026 年 10 月或之后的月度累积更新。',
      summaryError: '宿主探测未完成，详见下方错误。',
      probeError: '探测错误',
      baseContainer: 'BaseContainer',
      optionalCapabilities: '可选能力',
      uiCapabilities: 'UI 限制',
      warnings: '警告',
      tier: '隔离档位',
      daclAugmentation: 'DACL 增强',
      baseContainerApi: 'BaseContainer API',
      hostLoopbackIngress: '主机 loopback 入站',
      nativeCapture: '原生拒绝捕获',
      denyPaths: '拒绝路径',
      enumeratePaths: '路径枚举',
      identitylessLoopbackProxy: '无身份 loopback 代理',
      canBlockClipboardRead: '阻止读取剪贴板',
      canBlockClipboardWrite: '阻止写入剪贴板',
      canBlockInputInjection: '阻止输入注入',
      canBlockInputMethodChanges: '阻止输入法切换',
      canBlockExternalUiObjects: '阻止外部 UI 对象',
      canBlockGlobalUiNamespace: '阻止全局 UI 命名空间',
      canBlockDesktopSwitching: '阻止切换桌面',
      canBlockLogoffOrShutdown: '阻止注销或关机',
      canBlockSystemParameterChanges: '阻止系统参数更改',
      canBlockDisplaySettingsChanges: '阻止显示设置更改',
      unknown: '未知',
      present: '存在',
      notPresent: '不存在',
      supported: '支持',
      unsupported: '不支持',
      notRequired: '不需要',
      required: '需要',
    }

    const en = {
      title: 'Sandbox support status',
      description: 'Runs wxc-exec --probe on the Host and shows the ProcessContainer / BaseContainer capabilities the plugin relies on.',
      refresh: 'Refresh',
      refreshing: 'Checking…',
      loading: 'Checking Host support…',
      loadError: 'Could not read support status',
      retry: 'Retry',
      checkedAt: 'Checked at',
      statusSupported: 'Supported',
      statusUnsupported: 'Unsupported',
      statusError: 'Check failed',
      summarySupported: 'This Windows system provides the required BaseContainer capabilities.',
      summaryUnsupported: 'This Windows system does not provide all required BaseContainer capabilities.',
      unsupportedHint: 'Requires Windows 11 24H2 or later, with the October 2026 or later monthly cumulative update installed.',
      summaryError: 'The Host probe did not complete. See the error below.',
      probeError: 'Probe error',
      baseContainer: 'BaseContainer',
      optionalCapabilities: 'Optional capabilities',
      uiCapabilities: 'UI restrictions',
      warnings: 'Warnings',
      tier: 'Isolation tier',
      daclAugmentation: 'DACL augmentation',
      baseContainerApi: 'BaseContainer API',
      hostLoopbackIngress: 'Host loopback ingress',
      nativeCapture: 'Native denial capture',
      denyPaths: 'Denied paths',
      enumeratePaths: 'Path enumeration',
      identitylessLoopbackProxy: 'Identity-less loopback proxy',
      canBlockClipboardRead: 'Block clipboard read',
      canBlockClipboardWrite: 'Block clipboard write',
      canBlockInputInjection: 'Block input injection',
      canBlockInputMethodChanges: 'Block input method changes',
      canBlockExternalUiObjects: 'Block external UI objects',
      canBlockGlobalUiNamespace: 'Block global UI namespace',
      canBlockDesktopSwitching: 'Block desktop switching',
      canBlockLogoffOrShutdown: 'Block logoff or shutdown',
      canBlockSystemParameterChanges: 'Block system parameter changes',
      canBlockDisplaySettingsChanges: 'Block display settings changes',
      unknown: 'Unknown',
      present: 'Present',
      notPresent: 'Not present',
      supported: 'Supported',
      unsupported: 'Unsupported',
      notRequired: 'Not required',
      required: 'Required',
    }

    const CSS = [
      '.dsh-sandbox-mxc-support { display: flex; flex-direction: column; gap: 16px; padding: 8px 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-primary); }',
      '.dsh-sandbox-mxc-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }',
      '.dsh-sandbox-mxc-heading { display: flex; flex-direction: column; gap: 4px; min-width: 0; }',
      '.dsh-sandbox-mxc-title { margin: 0; font-size: 14px; line-height: 20px; font-weight: 500; }',
      '.dsh-sandbox-mxc-description { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }',
      '.dsh-sandbox-mxc-button { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; gap: 4px; flex: none; height: 36px; padding: 0 14px; border: 0.5px solid transparent; border-radius: var(--dsw-radius-md); background: transparent; box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsh-button-outline-color, var(--dsw-alias-border-l3)); color: var(--dsw-alias-label-primary); font: inherit; font-size: 14px; line-height: 22px; cursor: pointer; }',
      '.dsh-sandbox-mxc-button:disabled { cursor: not-allowed; opacity: 0.4; }',
      '@media (hover: hover) { .dsh-sandbox-mxc-button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); } }',
      '.dsh-sandbox-mxc-button:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active); }',
      '.dsh-sandbox-mxc-button:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }',
      '.dsh-sandbox-mxc-card { padding: 12px 16px; border: 0.5px solid var(--dsw-alias-settings-card-stroke); border-radius: var(--dsw-radius-xl); background: var(--dsw-alias-settings-card-fill); }',
      '.dsh-sandbox-mxc-summary { display: flex; flex-direction: column; gap: 4px; }',
      '.dsh-sandbox-mxc-status-line { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }',
      '.dsh-sandbox-mxc-status { display: inline-flex; align-items: center; gap: 6px; font-weight: 500; }',
      '.dsh-sandbox-mxc-dot { position: relative; display: inline-block; flex: none; width: 10px; height: 10px; }',
      ".dsh-sandbox-mxc-dot::after { content: ''; position: absolute; inset: 20%; border-radius: 50%; corner-shape: round; background: currentColor; }",
      '.dsh-sandbox-mxc-caption { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }',
      '.dsh-sandbox-mxc-summary-text { margin: 0; color: var(--dsw-alias-label-secondary); }',
      '.dsh-sandbox-mxc-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }',
      '.dsh-sandbox-mxc-section-title { margin: 0 0 4px; font-size: 13px; line-height: 20px; font-weight: 500; }',
      '.dsh-sandbox-mxc-subsection { margin-top: 12px; padding-top: 12px; border-top: 0.5px solid var(--dsw-alias-border-l2); }',
      '.dsh-sandbox-mxc-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 32px; padding: 4px 0; box-sizing: border-box; }',
      '.dsh-sandbox-mxc-row + .dsh-sandbox-mxc-row { border-top: 0.5px solid var(--dsw-alias-border-l2); }',
      '.dsh-sandbox-mxc-row-label { min-width: 0; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }',
      '.dsh-sandbox-mxc-row-value { flex: 0 1 auto; min-width: 0; text-align: right; overflow-wrap: anywhere; }',
      '.dsh-sandbox-mxc-ok { color: var(--dsw-alias-state-success-primary); }',
      '.dsh-sandbox-mxc-bad { color: var(--dsw-alias-state-error-primary); }',
      '.dsh-sandbox-mxc-muted { color: var(--dsw-alias-label-tertiary); }',
      '.dsh-sandbox-mxc-error { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--dsw-alias-state-error-primary); font-family: var(--ds-font-family-code); font-size: 12px; line-height: 18px; }',
      '.dsh-sandbox-mxc-warning-list { margin: 0; padding-left: 18px; color: var(--dsw-alias-state-warn-primary); }',
      '.dsh-sandbox-mxc-warning-list li { margin: 2px 0; overflow-wrap: anywhere; }',
    ].join(' ')

    function isObject(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value)
    }

    function boolText(t, value) {
      return value === true ? t('supported') : value === false ? t('unsupported') : t('unknown')
    }

    function presenceText(t, value) {
      return value === true ? t('present') : value === false ? t('notPresent') : t('unknown')
    }

    function boolTone(value, required) {
      if (value === true) return 'ok'
      if (value === false) return required ? 'bad' : 'muted'
      return 'muted'
    }

    function row(field, label, value, tone) {
      return h('div', { className: 'dsh-sandbox-mxc-row', key: field, 'data-field': field },
        h('span', { className: 'dsh-sandbox-mxc-row-label' }, label),
        h('span', { className: 'dsh-sandbox-mxc-row-value' + (tone === undefined ? '' : ' dsh-sandbox-mxc-' + tone) }, value))
    }

    function formatTime(value) {
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return String(value === undefined ? '' : value)
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    }

    function errorCard(title, detail, key) {
      return h('div', { className: 'dsh-sandbox-mxc-card', role: 'alert', key },
        h('h5', { className: 'dsh-sandbox-mxc-section-title' }, title),
        h('pre', { className: 'dsh-sandbox-mxc-error' }, String(detail)))
    }

    function statusPresentation(t, status) {
      if (status === 'supported') {
        return { label: t('statusSupported'), summary: t('summarySupported'), tone: 'ok' }
      }
      if (status === 'unsupported') {
        return { label: t('statusUnsupported'), summary: t('summaryUnsupported'), tone: 'bad' }
      }
      return { label: t('statusError'), summary: t('summaryError'), tone: 'bad' }
    }

    function SupportSection({ t }) {
      const [data, setData] = useState(null)
      const [refreshError, setRefreshError] = useState(null)
      const [loading, setLoading] = useState(true)
      const controllerRef = useRef(null)
      // The stable load callback reads the latest displayed data through this ref.
      const dataRef = useRef(null)
      const load = useCallback(() => {
        if (controllerRef.current !== null) controllerRef.current.abort()
        const controller = new AbortController()
        controllerRef.current = controller
        setLoading(true)
        setRefreshError(null)
        const url = new URL(ROUTE, document.baseURI).href
        fetch(url, { signal: controller.signal, cache: 'no-store', headers: { accept: 'application/json' } })
          .then(async response => {
            if (!response.ok) throw new Error('HTTP ' + response.status)
            const body = await response.json()
            if (!isObject(body)) throw new Error('invalid response')
            if (controller.signal.aborted) return
            // The Host reports probe failures as HTTP 200 error data. Keep the
            // last usable result visible and surface the failure separately.
            if (body.status === 'error' && dataRef.current !== null && dataRef.current.status !== 'error') {
              setRefreshError({
                title: 'probeError',
                detail: typeof body.error === 'string' ? body.error : undefined,
              })
            } else {
              dataRef.current = body
              setData(body)
            }
            setLoading(false)
          })
          .catch(error => {
            if (controller.signal.aborted) return
            setRefreshError({
              title: 'loadError',
              detail: error instanceof Error ? error.message : String(error),
            })
            setLoading(false)
          })
      }, [])
      useEffect(() => {
        load()
        return () => { controllerRef.current?.abort() }
      }, [load])

      const facts = data !== null && isObject(data.facts) ? data.facts : null
      const warnings = data !== null && Array.isArray(data.warnings) ? data.warnings : []
      const failed = refreshError !== null || (data !== null && data.status === 'error')
      const children = [h('style', { key: 'style' }, CSS)]
      children.push(h('div', { className: 'dsh-sandbox-mxc-header', key: 'header' },
        h('div', { className: 'dsh-sandbox-mxc-heading' },
          h('h4', { className: 'dsh-sandbox-mxc-title', id: TITLE_ID }, t('title')),
          h('p', { className: 'dsh-sandbox-mxc-description' }, t('description'))),
        h('button', {
          type: 'button',
          className: 'dsh-sandbox-mxc-button',
          onClick: load,
          disabled: loading,
        }, loading ? t('refreshing') : failed ? t('retry') : t('refresh'))))

      if (loading && data === null) {
        children.push(h('div', { className: 'dsh-sandbox-mxc-card', role: 'status', key: 'loading' }, t('loading')))
      }
      if (refreshError !== null) {
        const detail = refreshError.detail === undefined ? t('summaryError') : refreshError.detail
        children.push(errorCard(t(refreshError.title), detail, 'refresh-error'))
      }
      if (data !== null) {
        const presentation = statusPresentation(t, data.status)
        const checkedAt = data.checkedAt === undefined ? '' : t('checkedAt') + ' ' + formatTime(data.checkedAt)
        const caption = loading
          ? (checkedAt === '' ? t('refreshing') : checkedAt + ' · ' + t('refreshing'))
          : checkedAt
        children.push(h('div', {
          className: 'dsh-sandbox-mxc-card dsh-sandbox-mxc-summary',
          'aria-live': 'polite',
          'aria-busy': loading ? 'true' : 'false',
          key: 'summary',
        },
          h('div', { className: 'dsh-sandbox-mxc-status-line' },
            h('span', { className: 'dsh-sandbox-mxc-status dsh-sandbox-mxc-' + presentation.tone },
              h('span', { className: 'dsh-sandbox-mxc-dot', 'aria-hidden': true }),
              presentation.label),
            caption === ''
              ? null
              : h('span', { className: 'dsh-sandbox-mxc-caption' }, caption)),
          h('p', { className: 'dsh-sandbox-mxc-summary-text' }, presentation.summary),
          data.status === 'unsupported'
            ? h('p', { className: 'dsh-sandbox-mxc-hint' }, t('unsupportedHint'))
            : null))

        if (data.status === 'error' && data.error !== undefined) {
          children.push(errorCard(t('probeError'), data.error, 'probe-error'))
        }

        if (facts !== null) {
          const tier = facts.tier
          const dacl = facts.needsDaclAugmentation
          const requiredRows = [
            row('tier', t('tier'), typeof tier === 'string' ? tier : t('unknown'),
              tier === 'base-container' ? 'ok' : typeof tier === 'string' ? 'bad' : 'muted'),
            row('needsDaclAugmentation', t('daclAugmentation'),
              dacl === false ? t('notRequired') : dacl === true ? t('required') : t('unknown'),
              dacl === false ? 'ok' : dacl === true ? 'bad' : 'muted'),
            row('baseContainerApiPresent', t('baseContainerApi'), presenceText(t, facts.baseContainerApiPresent), boolTone(facts.baseContainerApiPresent, true)),
            row('baseContainerSupportsIngressHostLoopbackAllow', t('hostLoopbackIngress'), boolText(t, facts.baseContainerSupportsIngressHostLoopbackAllow), boolTone(facts.baseContainerSupportsIngressHostLoopbackAllow, true)),
          ]
          const optionalRows = OPTIONAL_FIELDS.map(([field, key]) =>
            row(field, t(key), boolText(t, facts[field]), boolTone(facts[field], false)))
          children.push(h('div', { className: 'dsh-sandbox-mxc-card', key: 'base-container' },
            h('h5', { className: 'dsh-sandbox-mxc-section-title' }, t('baseContainer')),
            requiredRows,
            h('div', { className: 'dsh-sandbox-mxc-subsection' },
              h('h6', { className: 'dsh-sandbox-mxc-section-title' }, t('optionalCapabilities')),
              optionalRows)))

          const uiCapabilities = isObject(facts.uiCapabilities) ? facts.uiCapabilities : {}
          children.push(h('div', { className: 'dsh-sandbox-mxc-card', key: 'ui' },
            h('h5', { className: 'dsh-sandbox-mxc-section-title' }, t('uiCapabilities')),
            UI_CAPABILITIES.map(capability =>
              row(capability, t(capability), boolText(t, uiCapabilities[capability]), boolTone(uiCapabilities[capability], true)))))
        }

        if (warnings.length > 0) {
          children.push(h('div', { className: 'dsh-sandbox-mxc-card', key: 'warnings' },
            h('h5', { className: 'dsh-sandbox-mxc-section-title' }, t('warnings')),
            h('ul', { className: 'dsh-sandbox-mxc-warning-list' },
              warnings.map((warning, index) => h('li', { key: index }, String(warning))))))
        }
      }

      return h('section', { className: 'dsh-sandbox-mxc-support', 'aria-labelledby': TITLE_ID }, children)
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'sandbox-mxc: settings copy')
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: '@chuikingshek/dsh-sandbox-mxc',
          locale: NS,
        }, SupportSection))
      },
    }
  },
})
