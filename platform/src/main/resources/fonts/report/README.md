# Report PDF fonts

Source: https://github.com/notofonts/noto-cjk
Pinned commit: `f8d157532fbfaeda587e826d4cd5b21a49186f7c`
Source file: `Sans/Variable/TTF/Subset/NotoSansSC-VF.ttf`
License: SIL Open Font License 1.1 (see OFL.txt).

Static TrueType instances generated with fontTools 4.59.2 at wght=400 and wght=700.
No character subsetting is applied to these resources. PDFBox embeds only used glyphs.
The packaged fonts provide the upstream Simplified Chinese coverage; unsupported glyphs fail export rather than silently replacing data.

The variable font defaults to Thin. Set distinct static style names and flags so desktop applications can distinguish the weights. The original outlines, character map and advances are unchanged. Install both files on the desktop used to reprint Excel workbooks.

Generation from the pinned source (retain the original static build timestamps):

```python
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
def identify(font, name):
    bold = name == 'Bold'
    ps = 'NotoSansSC-' + name
    for record in font['name'].names:
        if record.nameID in (2, 17):
            record.string = name
        elif record.nameID == 3:
            record.string = record.toUnicode().replace('NotoSansSC-Thin', ps)
        elif record.nameID == 4:
            record.string = 'Noto Sans SC ' + name
        elif record.nameID == 6:
            record.string = ps
    font['head'].macStyle = (font['head'].macStyle & ~1) | int(bold)
    os2 = font['OS/2']
    os2.fsSelection = (os2.fsSelection & ~96) | (32 if bold else 64)
    font.recalcTimestamp = False

for weight, name in [(400, "Regular"), (700, "Bold")]:
    font = TTFont("NotoSansSC-VF.ttf")
    instantiateVariableFont(font, {"wght": weight}, inplace=True)
    identify(font, name)
    font["head"].modified = {400: 3872102610, 700: 3872102617}[weight]
    font.save(f"NotoSansSC-{name}.ttf")
```

SHA-256:

- `aurabot-NotoSansSC-VF.ttf`: `d68bafcb48a2707749396aa12bbbd833cb70401f3a9a689fd2902c7e0d295964`
- `NotoSansSC-Bold.ttf`: `1731a96f64488bb537e4a63b550cef7a9b4b7ed9e06bbb9189cc4ca358ac8ac4`
- `NotoSansSC-Regular.ttf`: `28ce34e55390f13dc6b609d020fc954c0735d76495d91bf227f5166a06bb0a63`
