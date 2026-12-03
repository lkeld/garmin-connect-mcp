# dmgbuild settings for the Garmin Connect MCP installer disk image (used by packaging/macos/make-dmg.sh).
# dmgbuild writes the Finder layout (.DS_Store) itself, so no Finder scripting is involved.
# Inputs arrive as -D defines: app (path to the .app), icon (volume icon .icns), background (1x PNG;
# the background@2x.png next to it is combined into a Retina TIFF automatically).
import os.path

app = defines["app"]  # noqa: F821 (provided by dmgbuild)
app_name = os.path.basename(app.rstrip("/"))

# Image: zlib level 9 like before; readable on every supported macOS (13+).
format = "UDZO"
compression_level = 9
filesystem = "HFS+"

# Contents. No hide_extensions: it writes Finder info onto the signed bundle, which strict code-signature
# checks reject (Finder hides ".app" by default anyway).
files = [app]
symlinks = {"Applications": "/Applications"}
icon = defines["icon"]  # noqa: F821
background = defines["background"]  # noqa: F821

# Window: 640 x 420 pt of content. The frame height includes the title bar (32 pt on macOS 26+, 28 pt before);
# the artwork is 440 pt tall so the bottom never shows an unpainted strip. Origin is measured from the
# bottom-left of the screen.
window_rect = ((400, 300), (640, 452))
default_view = "icon-view"
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
show_icon_preview = False

# Icons: centres must match the slots drawn in background.svg.
icon_size = 128
text_size = 13
label_pos = "bottom"
arrange_by = None
icon_locations = {
    app_name: (170, 208),
    "Applications": (470, 208),
}
