// Public kernel access retains synchronous registration, including direct
// callers outside the plugin SDK. The shell boots the same singleton lazily.
import { compileProps } from './widgets/schema-compiler'
import * as runtime from './kernel-runtime'
import type { Kernel, KernelOptions } from './kernel-runtime'

export type { Kernel, KernelOptions, PluginContext } from './kernel-runtime'

function prepared(kernel: Kernel): Kernel {
  kernel.widgetRegistry.useCompiler(compileProps)
  kernel.columnRegistry.useCompiler(compileProps)
  return kernel
}

export function createKernel(options?: KernelOptions) {
  return prepared(runtime.createKernel(options))
}
export function resetKernel(options?: KernelOptions) {
  return prepared(runtime.resetKernel(options))
}
export function getKernel() {
  return prepared(runtime.getKernel())
}
