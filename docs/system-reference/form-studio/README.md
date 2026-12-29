# Form Studio V5 interactive design candidate

Open [index.html](./index.html) directly in a desktop browser. This standalone Chinese-language proposal uses fictional data and embeds the existing product mark and licensed Lucide icons. It needs no API, account or package installation. The screen design is a candidate for review.

## Scenarios

- Purchase request opens first. Drag a component into the grid, double-click a label to rename it, resize with the blue edge handle, or use the content, style and rules inspector. In preview change quantities and compare the desktop table with narrow-screen cards.
- Choose customer details from the top-left menu. Try simulated contact extraction, review changed field markers and undo. Existing, protected and read-only values stay untouched on fill.
- Choose expenses and submit without a receipt. Check inline validation, choose a sample file, then open the simulated confirmation.

## Maintenance and boundaries

Edit the single HTML source here. The scene definitions, defaults, component groups, renderer and interactions are inline. Use the browser console to check errors during changes. Recheck all three scenarios, constrained widths, drag and drop, undo, save and reload. The supplied V4 acceptance images informed the layout. This candidate covers representative controls and does not implement the full production property matrix.

Save persists design state in local browser storage when allowed. Use the top-right menu to restore an example. Preview data is disposable. Binding choices are illustrative. AI, approvals and publishing are simulations. A selected attachment is represented by its name only. Use fictional inputs throughout.

## OSS implementation

The production entry is the unified designer for a form page. Existing forms open the outline. Select the component library to search or drag controls. With no selection, inserting a field uses the first available section. Double-click a selected field to edit its localized label, use the right edge or the style tab to resize, and open the plus menu for insertion after the current field. Delete operates on the canvas selection while editing. Text inputs retain their native keyboard behavior. The toolbar overflow contains the available kind, template, import/export and history controls.

The inspector filters settings by block and context. Search spans content, style and rules. The simple editors cover string options, equality conditions on model fields and a custom required message. Compound conditions, typed options and localized option labels remain editable in JSON. Preview devices constrain the frame. A phone preset in a desktop browser does not emulate a physical device.

For a procurement detail table, place a repeater with plain input, number or money fields and bind two distinct numeric fields as quantity and unit price. The optional mapping is stored in `props.lineAmount`. For example, use `{"quantity":"qty","price":"unitPrice"}`. Conditional or permission-controlled children retain their ordinary rendering. Amounts are display values. Each line uses decimal multiplication rounded half up to two decimal places before summing. Incomplete rows show a dash. Saving writes the source fields only. The application remains responsible for authoritative totals and business validation.

Customer extraction uses the configured tenant provider and shows which values still match the applied result. Receipt validation and submission use the existing upload and form services. The three sample records in the standalone proposal are not installed as production data.
