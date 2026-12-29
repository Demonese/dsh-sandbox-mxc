import assert from 'node:assert/strict'
import test from 'node:test'

function fakeReact() {
  return {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useCallback: callback => callback,
    useEffect: () => {},
    useRef: value => ({ current: value }),
    useState: value => [value, () => {}],
  }
}

function sameDependencies(left, right) {
  return Array.isArray(left) && Array.isArray(right)
    && left.length === right.length
    && left.every((value, index) => Object.is(value, right[index]))
}

/** Minimal stateful hook runtime for driving the client component's async state flow without a browser or React dependency. */
function createHookRuntime() {
  const hooks = []
  let cursor = 0
  let queuedEffects = []

  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) {
      const position = cursor++
      if (hooks[position] === undefined) {
        hooks[position] = { value: typeof initial === 'function' ? initial() : initial }
      }
      const hook = hooks[position]
      return [hook.value, next => {
        const value = typeof next === 'function' ? next(hook.value) : next
        if (!Object.is(value, hook.value)) hook.value = value
      }]
    },
    useRef(initial) {
      const position = cursor++
      if (hooks[position] === undefined) hooks[position] = { current: initial }
      return hooks[position]
    },
    useCallback(callback, deps) {
      const position = cursor++
      const previous = hooks[position]
      if (previous === undefined || !sameDependencies(previous.deps, deps)) {
        hooks[position] = { callback, deps }
      }
      return hooks[position].callback
    },
    useEffect(effect, deps) {
      const position = cursor++
      const previous = hooks[position]
      if (previous === undefined || deps === undefined || !sameDependencies(previous.deps, deps)) {
        queuedEffects.push({ position, effect, deps })
      }
    },
  }

  return {
    react,
    render(component, props) {
      cursor = 0
      queuedEffects = []
      const tree = component(props)
      const effects = queuedEffects
      queuedEffects = []
      for (const { position, effect, deps } of effects) {
        const previous = hooks[position]
        if (typeof previous?.cleanup === 'function') previous.cleanup()
        const cleanup = effect()
        hooks[position] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined }
      }
      return tree
    },
    unmount() {
      for (const hook of hooks) {
        if (typeof hook?.cleanup === 'function') hook.cleanup()
      }
    },
  }
}

function flattenTree(node, result = []) {
  if (Array.isArray(node)) {
    for (const child of node) flattenTree(child, result)
  } else if (node !== null && typeof node === 'object') {
    result.push(node)
    flattenTree(node.children, result)
  }
  return result
}

function textOf(node) {
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return textOf(node.children)
}

function hasClass(node, className) {
  return typeof node?.props?.className === 'string'
    && node.props.className.split(/\s+/).includes(className)
}

function findNode(root, predicate) {
  return flattenTree(root).find(predicate)
}

test('client bundle registers the plugin-details page without requiring Web services at import time', async () => {
  let registration
  const previousWindow = globalThis.window
  globalThis.window = {
    __ModuleLoader__: {
      load(value) { registration = value },
    },
  }
  try {
    await import('../client.js')
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
  assert.equal(registration.id, '@chuikingshek/dsh-sandbox-mxc')
  assert.equal(typeof registration.factory, 'function')

  const entry = registration.factory(name => {
    assert.equal(name, 'react')
    return fakeReact()
  })
  assert.deepEqual(entry.inject, ['slots', 'locale'])
  assert.equal(typeof entry.apply, 'function')

  const dictionaries = []
  const sections = []
  const ctx = {
    effect(callback) { return callback() },
    locale: {
      register(namespace, dictionary) {
        dictionaries.push({ namespace, dictionary })
        return () => {}
      },
      bind(namespace) { return key => namespace + '.' + key },
    },
    slots: {
      inject(name, callback) {
        assert.equal(name, 'plugins.bundle.config')
        return callback()
      },
      register(options, component) {
        sections.push({ options, component })
        return () => {}
      },
    },
  }
  entry.apply(ctx)
  assert.equal(dictionaries.length, 1)
  assert.equal(dictionaries[0].namespace, 'settings.sandboxMxc')
  assert.equal(typeof dictionaries[0].dictionary.zh.title, 'string')
  assert.equal(typeof dictionaries[0].dictionary.en.title, 'string')
  assert.match(dictionaries[0].dictionary.zh.unsupportedHint, /Windows 11 24H2/u)
  assert.match(dictionaries[0].dictionary.zh.unsupportedHint, /2026 年 10 月/u)
  assert.match(dictionaries[0].dictionary.zh.unsupportedHint, /月度累积更新/u)
  assert.match(dictionaries[0].dictionary.en.unsupportedHint, /Windows 11 24H2/u)
  assert.match(dictionaries[0].dictionary.en.unsupportedHint, /October 2026/u)
  assert.match(dictionaries[0].dictionary.en.unsupportedHint, /monthly cumulative update/u)
  assert.equal(sections.length, 1)
  assert.equal(sections[0].options.name, 'plugins.bundle.config')
  assert.equal(sections[0].options.key, '@chuikingshek/dsh-sandbox-mxc')
  assert.equal(sections[0].options.locale, 'settings.sandboxMxc')
  assert.equal(typeof sections[0].component, 'function')

  const tree = sections[0].component({ t: key => 'settings.sandboxMxc.' + key })
  assert.equal(tree.type, 'section')
  assert.equal(tree.props.className, 'dsh-sandbox-mxc-support')
  assert.equal(tree.props['aria-labelledby'], 'dsh-sandbox-mxc-title')
  const title = findNode(tree, node => node.type === 'h4' && node.props?.id === 'dsh-sandbox-mxc-title')
  assert.equal(textOf(title), 'settings.sandboxMxc.title')
  assert.equal(flattenTree(tree).some(node => ['h1', 'h2', 'h3'].includes(node.type)), false)
  const loading = tree.children.flat(Infinity).find(child => child !== null && child.type === 'div' && child.props?.role === 'status')
  assert.equal(loading?.children?.[0], 'settings.sandboxMxc.loading')

  const style = tree.children.flat(Infinity).find(child => child.type === 'style')
  assert.equal(typeof style?.children?.[0], 'string')
  const classNames = [...style.children[0].matchAll(/\.([a-z][a-z0-9-]*)/g)].map(match => match[1])
  assert.ok(classNames.length > 0)
  for (const className of classNames) assert.ok(className.startsWith('dsh-sandbox-mxc-'), className)
  assert.match(style.children[0], /\.dsh-sandbox-mxc-warning-list li \{[^}]*overflow-wrap: anywhere/u)
  assert.match(style.children[0], /\.dsh-sandbox-mxc-row-label \{[^}]*overflow-wrap: anywhere/u)
  assert.match(style.children[0], /\.dsh-sandbox-mxc-row-value \{[^}]*overflow-wrap: anywhere/u)
})

test('refresh keeps the previous status visible and shows failed refreshes above it', async () => {
  const pending = []
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  const previousFetch = globalThis.fetch
  let registration
  globalThis.window = {
    __ModuleLoader__: {
      load(value) { registration = value },
    },
  }
  globalThis.document = { baseURI: 'http://dsh.test/' }
  globalThis.fetch = (url, options) => {
    const request = { url: String(url), options }
    request.promise = new Promise((resolve, reject) => {
      request.resolve = resolve
      request.reject = reject
    })
    pending.push(request)
    return request.promise
  }
  const runtime = createHookRuntime()
  try {
    await import('../client.js?refresh-feedback')
    const sections = []
    const entry = registration.factory(name => {
      assert.equal(name, 'react')
      return runtime.react
    })
    entry.apply({
      effect(callback) { return callback() },
      locale: {
        register() { return () => {} },
        bind(namespace) { return key => namespace + '.' + key },
      },
      slots: {
        inject(name, callback) {
          assert.equal(name, 'plugins.bundle.config')
          return callback()
        },
        register(options, component) {
          sections.push({ options, component })
          return () => {}
        },
      },
    })
    const t = key => 'settings.sandboxMxc.' + key
    const Component = sections[0].component
    const initialStatus = {
      status: 'supported',
      checkedAt: '2026-12-30T00:00:00.000Z',
      warnings: [],
      facts: {
        tier: 'base-container',
        needsDaclAugmentation: false,
        uiCapabilities: { canBlockClipboardRead: true },
      },
    }
    const flush = () => new Promise(resolve => setImmediate(resolve))
    let tree = runtime.render(Component, { t })
    assert.ok(textOf(tree).includes(t('loading')))
    assert.equal(pending.length, 1)
    assert.equal(pending[0].url, 'http://dsh.test/api/sandbox-mxc/support-status')
    assert.equal(pending[0].options.cache, 'no-store')

    pending[0].resolve({ ok: true, status: 200, json: async () => initialStatus })
    await flush()
    tree = runtime.render(Component, { t })
    let summary = findNode(tree, node => hasClass(node, 'dsh-sandbox-mxc-summary'))
    assert.equal(summary.props['aria-busy'], 'false')
    assert.ok(textOf(tree).includes(t('statusSupported')))
    assert.ok(textOf(tree).includes('base-container'))
    assert.equal(textOf(tree).includes(t('refreshing')), false)
    assert.equal(textOf(tree).includes(t('unsupportedHint')), false)
    const headings = flattenTree(tree).filter(node => /^h[1-6]$/.test(node.type))
    assert.ok(headings.some(node => node.type === 'h4' && node.props?.id === 'dsh-sandbox-mxc-title'))
    assert.ok(headings.some(node => node.type === 'h5' && textOf(node) === t('baseContainer')))
    assert.ok(headings.some(node => node.type === 'h6' && textOf(node) === t('optionalCapabilities')))
    assert.equal(headings.some(node => ['h1', 'h2', 'h3'].includes(node.type)), false)

    const refresh = findNode(tree, node => node.type === 'button')
    refresh.props.onClick()
    assert.equal(pending.length, 2)
    tree = runtime.render(Component, { t })
    const checkingButton = findNode(tree, node => node.type === 'button')
    assert.equal(checkingButton.props.disabled, true)
    assert.equal(textOf(checkingButton), t('refreshing'))
    summary = findNode(tree, node => hasClass(node, 'dsh-sandbox-mxc-summary'))
    assert.equal(summary.props['aria-busy'], 'true')
    const caption = findNode(tree, node => hasClass(node, 'dsh-sandbox-mxc-caption'))
    assert.ok(textOf(caption).includes(t('checkedAt')))
    assert.ok(textOf(caption).includes(t('refreshing')))
    assert.ok(textOf(tree).includes(t('statusSupported')))
    assert.ok(textOf(tree).includes('base-container'))

    pending[1].resolve({ ok: false, status: 500, json: async () => ({}) })
    await flush()
    tree = runtime.render(Component, { t })
    const cards = flattenTree(tree).filter(node => hasClass(node, 'dsh-sandbox-mxc-card'))
    const errorIndex = cards.findIndex(node => textOf(node).includes(t('loadError')))
    const summaryIndex = cards.findIndex(node => hasClass(node, 'dsh-sandbox-mxc-summary'))
    assert.ok(errorIndex !== -1)
    assert.ok(summaryIndex > errorIndex, 'the refresh error must appear above retained data')
    assert.ok(textOf(cards[errorIndex]).includes('HTTP 500'))
    assert.equal(cards[errorIndex].props.role, 'alert')
    const retryButton = findNode(tree, node => node.type === 'button')
    assert.equal(retryButton.props.disabled, false)
    assert.equal(textOf(retryButton), t('retry'))
    summary = findNode(tree, node => hasClass(node, 'dsh-sandbox-mxc-summary'))
    assert.equal(summary.props['aria-busy'], 'false')
    assert.ok(textOf(tree).includes(t('checkedAt')))
    assert.ok(textOf(tree).includes(t('statusSupported')))
    assert.ok(textOf(tree).includes('base-container'))
    assert.equal(textOf(tree).includes(t('refreshing')), false)

    retryButton.props.onClick()
    assert.equal(pending.length, 3)
    const recoveredStatus = {
      status: 'supported',
      checkedAt: '2026-12-30T00:00:05.000Z',
      warnings: ['second'],
      facts: {
        tier: 'base-container',
        needsDaclAugmentation: false,
        uiCapabilities: { canBlockClipboardRead: true },
      },
    }
    pending[2].resolve({ ok: true, status: 200, json: async () => recoveredStatus })
    await flush()
    tree = runtime.render(Component, { t })
    assert.equal(textOf(tree).includes(t('loadError')), false)
    assert.ok(textOf(tree).includes(t('warnings')))
    assert.ok(textOf(tree).includes('second'))
    const refreshAgain = findNode(tree, node => node.type === 'button')
    assert.equal(textOf(refreshAgain), t('refresh'))
    refreshAgain.props.onClick()
    assert.equal(pending.length, 4)
    tree = runtime.render(Component, { t })
    // A probe failure arrives as HTTP 200 error data and must retain the old status too.
    pending[3].resolve({ ok: true, status: 200, json: async () => ({ status: 'error', error: 'probe failed' }) })
    await flush()
    tree = runtime.render(Component, { t })
    const probeCards = flattenTree(tree).filter(node => hasClass(node, 'dsh-sandbox-mxc-card'))
    const probeErrorIndex = probeCards.findIndex(node => textOf(node).includes(t('probeError')))
    const probeSummaryIndex = probeCards.findIndex(node => hasClass(node, 'dsh-sandbox-mxc-summary'))
    assert.ok(probeErrorIndex !== -1)
    assert.ok(probeSummaryIndex > probeErrorIndex, 'the probe error must appear above retained data')
    assert.ok(textOf(probeCards[probeErrorIndex]).includes('probe failed'))
    assert.equal(probeCards[probeErrorIndex].props.role, 'alert')
    const probeRetry = findNode(tree, node => node.type === 'button')
    assert.equal(textOf(probeRetry), t('retry'))
    const retainedSummary = findNode(tree, node => hasClass(node, 'dsh-sandbox-mxc-summary'))
    assert.equal(retainedSummary.props['aria-busy'], 'false')
    assert.ok(textOf(retainedSummary).includes(t('statusSupported')))
    assert.ok(textOf(tree).includes('base-container'))
    assert.ok(textOf(tree).includes(t('warnings')))
    assert.ok(textOf(tree).includes('second'))
    assert.equal(textOf(tree).includes(t('unsupportedHint')), false)

    // A successful retry can replace the old status with unsupported data and show its requirement hint.
    probeRetry.props.onClick()
    assert.equal(pending.length, 5)
    pending[4].resolve({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'unsupported',
        checkedAt: '2026-12-30T00:00:10.000Z',
        warnings: [],
        facts: {
          tier: 'appcontainer-bfs',
          needsDaclAugmentation: true,
          baseContainerApiPresent: false,
          baseContainerSupportsIngressHostLoopbackAllow: false,
          uiCapabilities: {},
        },
      }),
    })
    await flush()
    tree = runtime.render(Component, { t })
    assert.equal(textOf(tree).includes(t('probeError')), false)
    assert.ok(textOf(tree).includes(t('statusUnsupported')))
    assert.equal(textOf(findNode(tree, node => hasClass(node, 'dsh-sandbox-mxc-hint'))), t('unsupportedHint'))
    assert.equal(textOf(findNode(tree, node => node.type === 'button')), t('refresh'))
  } finally {
    runtime.unmount()
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
    globalThis.fetch = previousFetch
  }
})
