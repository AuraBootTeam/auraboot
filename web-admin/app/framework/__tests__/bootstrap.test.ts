import { describe, it, expect } from 'vitest'
import { definePlugin } from '@auraboot/plugin-sdk'
import { createKernel, getKernel, resetKernel } from '../bootstrap'

describe('bootstrap', () => {
  it('createKernel produces independent instances', () => {
    const a = createKernel()
    const b = createKernel()
    expect(a.routeRegistry).not.toBe(b.routeRegistry)
    expect(a.pluginLoader).not.toBe(b.pluginLoader)
  })

  it('getKernel returns the same singleton', () => {
    resetKernel()
    expect(getKernel()).toBe(getKernel())
  })

  it('resetKernel installs new hasFeature predicate', async () => {
    const k = resetKernel({ hasFeature: (key) => key === 'enabled.feature' })

    k.pluginLoader.install(definePlugin({
      manifest: {
        code: 'test.gated',
        name: 'Gated',
        version: '0.1.0',
        kind: 'enterprise',
        license: { featureKeys: ['disabled.feature'] },
      },
      setup: () => {},
    }))
    k.pluginLoader.enable('test.gated')
    const activated = await k.pluginLoader.activateAll()
    expect(activated).toEqual([])
    expect(k.pluginLoader.list()[0]!.inactiveReason).toMatch(/missing feature/)
  })

  it('end-to-end: install plugin → activate → routes show up', async () => {
    const k = createKernel()
    k.pluginLoader.install(definePlugin({
      manifest: { code: 'core.demo', name: 'Demo', version: '0.1.0', kind: 'core' },
      setup(ctx) {
        ctx.registerNavigationResource({
          key: 'demo.home',
          path: '/demo',
          title: 'Demo',
          source: 'plugin',
          menu: { order: 100 },
        })
      },
    }))
    k.pluginLoader.enable('core.demo')
    await k.pluginLoader.activateAll()

    expect(k.routeRegistry.findByKey('demo.home')?.path).toBe('/demo')
    expect(k.routeRegistry.getAll().map(r => r.key)).toContain('demo.home')
  })
})

it('prepares widget and column validators before activating schema-bearing plugins', async () => {
  const k = createKernel()
  const propsSchema = { type: 'object', required: ['amount'] }
  k.pluginLoader.install(definePlugin({
    manifest: { code: 'core.sample', name: 'Demo', version: '0.1.0', kind: 'core' },
    setup(ctx) {
      ctx.registerWidget({ type: 'money-input', component: () => null, propsSchema })
      ctx.registerColumnRenderer({ type: 'amount', component: () => null, propsSchema })
    },
  }))
  k.pluginLoader.enable('core.sample')
  expect(await k.pluginLoader.activateAll()).toEqual(['core.sample'])
  expect(k.widgetRegistry.validate('money-input', {}).valid).toBe(false)
  expect(k.columnRegistry.validate('amount', {}).valid).toBe(false)
  expect(k.widgetRegistry.validate('money-input', { amount: 1 }).valid).toBe(true)
})

it('refuses to activate a plugin with a malformed schema', async () => {
  const k = createKernel()
  k.pluginLoader.install(definePlugin({
    manifest: { code: 'core.invalid', name: 'Invalid', version: '0.1.0', kind: 'core' },
    setup(ctx) {
      ctx.registerWidget({ type: 'invalid', component: () => null, propsSchema: { type: 'unknown-type' } })
    },
  }))
  k.pluginLoader.enable('core.invalid')
  expect(await k.pluginLoader.activateAll()).toEqual([])
  expect(k.pluginLoader.list()[0]?.inactiveReason).toContain('invalid propsSchema')
  expect(k.widgetRegistry.resolve('invalid')).toBeUndefined()
})

it('supports direct synchronous schema registration through every public kernel entry', () => {
  const shared = resetKernel()
  expect(getKernel()).toBe(shared)
  for (const kernel of [createKernel(), shared]) {
    const propsSchema = { type: 'object', required: ['amount'] }
    kernel.widgetRegistry.register({ type: 'money', component: null, propsSchema })
    kernel.columnRegistry.register({ type: 'amount', component: null, propsSchema })
    expect(kernel.widgetRegistry.validate('money', {}).valid).toBe(false)
    expect(kernel.columnRegistry.validate('amount', { amount: 1 }).valid).toBe(true)
    expect(() => kernel.widgetRegistry.register({ type: 'bad', component: null, propsSchema: { type: 'invalid' } })).toThrow(/invalid propsSchema/)
  }
})
