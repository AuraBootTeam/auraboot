// Standalone registries retain synchronous schema compilation. The browser
// kernel uses registry-core and prepares the compiler during plugin setup.
import { WidgetRegistry as Widgets, ColumnRendererRegistry as Columns } from './registry-core'
import { compileProps } from './schema-compiler'

export type * from './registry-core'

export class WidgetRegistry extends Widgets {
  constructor() { super(compileProps) }
}

export class ColumnRendererRegistry extends Columns {
  constructor() { super(compileProps) }
}
