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
  assert.equal(sections.length, 1)
  assert.equal(sections[0].options.name, 'plugins.bundle.config')
  assert.equal(sections[0].options.key, '@chuikingshek/dsh-sandbox-mxc')
  assert.equal(sections[0].options.locale, 'settings.sandboxMxc')
  assert.equal(typeof sections[0].component, 'function')

  const tree = sections[0].component({ t: key => 'settings.sandboxMxc.' + key })
  assert.equal(tree.type, 'section')
  assert.equal(tree.props.className, 'dsh-sandbox-mxc-support')
  const loading = tree.children.flat(Infinity).find(child => child !== null && child.type === 'div' && child.props?.role === 'status')
  assert.equal(loading?.children?.[0], 'settings.sandboxMxc.loading')

  const style = tree.children.flat(Infinity).find(child => child.type === 'style')
  assert.equal(typeof style?.children?.[0], 'string')
  const classNames = [...style.children[0].matchAll(/\.([a-z][a-z0-9-]*)/g)].map(match => match[1])
  assert.ok(classNames.length > 0)
  for (const className of classNames) assert.ok(className.startsWith('dsh-sandbox-mxc-'), className)
})
