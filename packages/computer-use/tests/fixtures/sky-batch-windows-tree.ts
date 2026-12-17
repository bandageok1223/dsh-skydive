/**
 * Small, synthetic-content fixture in the exact line grammar observed in a
 * real DSH 0.3.0-rc.2 Windows getState tree (Clash Verge / WebView2, 258 rows).
 * All text is Example/Owner/Notes/Sam/Draft/Save, never log content.
 * Structural evidence retained from the real sample:
 *  - role names: Window, Other, Document, Group, Text, ComboBox, CheckBox, Button, ...
 *  - ordering: id, role, bare flags, keyed flags, optional "Name", optional = "value",
 *    then helpText/automationId/selection/patterns/bounds properties
 *  - value-writable ComboBox patterns include "Value"; CheckBox has Toggle+Value;
 *    Invoke-capable Button has patterns=["Invoke", "ScrollItem"]; Text rows carry
 *    selectionWritable=true and selection=unavailable; Document can be non-writable.
 * The disabled Discard Button and the Edit "Title" row at the end are synthetic
 * additions using the same grammar/tokens (confirmed in CuaProtocol.dll's format
 * strings); the single real tree did not contain an Edit or that disabled button.
 */
export const WINDOWS_FORM_TREE = [
  '- [42/7081284] Window "Example Form" patterns=["Transform", "Window"]',
  '  - [42/7604868] Other focused "Example Form" patterns=["ScrollItem", "ItemContainer"]',
  '    - [42/7736494/4/5/1/2] Document focused valueWritable=false selectionWritable=true "Form body" = "Example form" automationId="form-body" selection=unavailable patterns=["ScrollItem", "Value", "Scroll", "Text"]',
  '      - [42/7736494/4/5/1/1137] Text selectionWritable=true "Owner" = "Owner" selection=unavailable patterns=["ScrollItem", "Text"]',
  '      - [42/7736494/4/5/1/168] ComboBox expanded=false valueWritable=true "Owner" = "Sam" patterns=["ExpandCollapse", "ScrollItem", "Value", "Selection"]',
  '      - [42/7736494/4/5/1/1148] Text selectionWritable=true "Notes" = "Notes" selection=unavailable patterns=["ScrollItem", "Text"]',
  '      - [42/7736494/4/5/1/923] ComboBox expanded=false valueWritable=true "Notes" = "Draft" patterns=["ExpandCollapse", "ScrollItem", "Value", "Selection"]',
  '      - [42/7736494/4/5/1/1191] CheckBox valueWritable=true = "" patterns=["Toggle", "ScrollItem", "Value"]',
  '      - [42/7736494/4/5/1/21] Button "Save" patterns=["Invoke", "ScrollItem"]',
  '      - [42/7736494/4/5/1/22] Button disabled "Discard" patterns=["Invoke", "ScrollItem"]',
  '      - [42/7736494/4/5/1/30] Edit valueWritable=true "Title" = "Example" automationId="title" patterns=["Value", "Text"]',
].join('\n')

export const WINDOWS_FORM_ROWS = WINDOWS_FORM_TREE.split('\n')

/** Structural example of the only menu marker in the real tree's string table. */
export const WINDOWS_MENU_MARKER = '    [menu contents omitted; includeMenus:true]'
