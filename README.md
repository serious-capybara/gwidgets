# gWidgets (V0.1.1)

<img src="./icon.svg" width="128" height="128" alt="gWidgets icon" align="right" onerror="this.style.display='none'"/>

A customizable GNOME Shell extension that brings sleek desktop widgets to your Linux desktop, with support for GNOME Shell 45–51.

<img src="./preview.png" alt="gWidgets preview" align="center" onerror="this.style.display='none'"/>

gWidgets focuses on:

- **Adaptive Aesthetic:** Follows your GNOME system theme cleanly, or adopts a clean frosted glassmorphic look when paired with translucent blur and Liquid Glass pipelines.
- **Native Integration:** Seamlessly blends into the GNOME top panel, Overview, workspace animations, and GNOME system apps with flicker-free gesture transitions and per-display/orientation layout memory.
- **Lightweight & Fast:** Built with deferred startup loading, async I/O, cached image scaling, and zero idle polling for low memory and CPU usage.
- **Freedom:** Free and open-source software licensed under the GNU General Public License v3.0.

---

## Available Widgets

- **Analog Clock:** A real-time analog clock face with crisp vector hands and scalable hour/minute markings.
- **Digital Clock:** A scalable time display supporting 12-hour/24-hour formats, optional seconds, and AM/PM indicators.
- **Calendar:** A compact monthly calendar highlighting today's date with muted weekend styling.
- **Events:** Displays upcoming schedule items synced directly from GNOME Calendar and Evolution Data Server.
- **Weather:** Shows live temperature, conditions, feels-like status, manual refresh control, and multi-day forecasts powered by GNOME Weather or Open-Meteo.
- **Photos:** Showcases personal images or rotating slideshows configured independently per placed photo frame with fast cached decoding.
- **Battery:** Monitors battery charge levels for your computer alongside up to four connected Bluetooth devices.
- **Media Player:** Controls local players or phone media (via KDE Connect / GSConnect) with album artwork backgrounds, interactive seeking, and word-by-word synced lyrics via LRCLIB.
- **Tasks:** Provides a persistent desktop checklist with compact 2-line previews, animated scrollable **Compose** (`+`, up to 300 words) and **View** popups, drag-selectable copyable text, in-place **Edit**, completion toggles, and animated delete.
- **GitHub Activity:** Renders the contribution heatmap graph and commit statistics for any public GitHub profile.
- **App Launcher:** Creates a clean desktop grid for quick one-click launching of installed applications.
- **Screen Time:** Tracks local focused-application usage with hourly breakdowns and multi-day history.
- **Stocks:** Displays live market quotes, automatic 5-minute updates, percentage changes, and recent trend sparklines for configured symbols.

---

## Smart Layout, Resizing, and Per-Widget Customization

- **Fixed Edit Mode Control Bar:** Selecting any placed widget in Edit Mode opens a pinned top-center bar with **Ratio**, **Resize**, and **Font** tabs so controls stay anchored in place while resizing.
- **Multiple Aspect Ratios:** Switch any widget across **`1:1`**, **`4:3`**, **`3:4`**, and **`20:9`** aspect ratios directly from the **Ratio** tab.
- **Smart Neighbor-Aware Resize Compensation:** Scale any widget smoothly across **`40%`–`100%`** in the **Resize** tab; resizing or switching ratios automatically preserves monitor edge/corner gaps, shifts into collision-free slack when available, and stops cleanly flush at neighboring widgets instead of overlapping or jumping away.
- **Smart Edge & Span Auto-Fit + 3-Grid Snapping:** Dragging widgets within **3 grids (`60px`)** snaps edges and spacing cleanly; placing, moving, or settling a widget near (`≤ 60px`) an adjacent neighbor row or stacked column automatically matches its outer width or height so multi-widget groups align flush without leftover gaps.
- **Radius-Aware Corner Padding:** All widgets dynamically scale internal content margins relative to corner roundness (`12px`–`40px`) so text, icons, and controls clear rounded corners cleanly at every size.
- **Individual Font Controls:** Customize **title**, **subtitle**, and **body** font sizes independently on each placed widget.
- **Multi-Monitor & Orientation Snapshots:** Automatically saves widget positions per screen resolution and orientation (landscape, portrait, external monitors), proportionally projects new screen dimensions, and supports JSON layout export/import in Preferences.
- **Surface, Blur & Spacing Controls:** Choose **System**, **Light**, or **Dark** themes, enable translucent desktop blur or **Blur my Shell** sync, customize corner radius (`12px`–`40px`), toggle the **Widget stroke** border, and configure exact **Gap between widgets** and **Screen edge margin** spacing.
- **Gallery & Overview:** Open the searchable, categorized widget gallery anytime with **Super+W** or the top-panel launcher, drag previews directly onto your desktop or workspace previews, and manage everything through Preferences.

---

## Getting the Preview Look

To achieve a cohesive frosted glassmorphic GNOME setup like the preview screenshot above, consider pairing **gWidgets** with these extensions:

- **[Blur my Shell](https://github.com/aunetx/blur-my-shell)** by [aunetx](https://github.com/aunetx) — Enable Window List blur (such as the Liquid Glass pipeline) and turn on **Connect to Blur My Shell** while toggling **Widget stroke** off in gWidgets' Appearance settings for borderless frosted glass widgets.
- **[Isle](https://github.com/zickrian/isle)** by [zickrian](https://github.com/zickrian) — Adds the compact Dynamic Island-style pill integration in the GNOME top bar.
- **[Just Perfection](https://extensions.gnome.org/extension/3843/just-perfection/)** — Customize top-panel behavior, animations, and minimal shell UI elements to keep your desktop clean.

---

## Prerequisites

1. **GNOME Shell:** Versions 45 through 51.
2. **Weather widget:** GNOME Weather and the GWeather typelib (`gir1.2-gweather-4.0`) for GNOME Weather integration (Open-Meteo works out of the box).
3. **Events widget:** GNOME Calendar and Evolution Data Server (`ECal` and `EDataServer` typelibs) to display calendar events.

---

## Installation

### Manual Installation

```bash
git clone https://github.com/serious-capybara/gwidgets.git
cd gwidgets
glib-compile-schemas schemas/
mkdir -p ~/.local/share/gnome-shell/extensions/gwidgets@serious-capybara.com
cp -r compatibility.js desktop extension.js gallery LICENSE locale logger.js metadata.json preferences prefs.js schemas stylesheet.css utils widgetGallery.js widgets workspaceIntegration.js ~/.local/share/gnome-shell/extensions/gwidgets@serious-capybara.com/
```

Log out and back in (on Wayland) if enabling for the first time, then enable **gWidgets** via GNOME **Extensions** (`gnome-extensions enable gwidgets@serious-capybara.com`).

---

## Issues & Contact

Bug reports, feature requests, and questions can be opened on the [GitHub issue tracker](https://github.com/serious-capybara/gwidgets/issues).

---

## Privacy & Data Sources

Optional widgets only access public network endpoints when enabled/placed, and never collect telemetry or user accounts:

- **Weather:** GNOME Weather (`libgweather`) or [Open-Meteo](https://open-meteo.com/) (free non-commercial weather & geocoding API under CC BY 4.0, attributed in the widget and Preferences).
- **Media Player Lyrics:** [LRCLIB](https://lrclib.net/) for synced lyrics lookups (credited in the Lyrics view).
- **Stocks:** Yahoo Finance chart quotes endpoint for ticker prices and sparklines.
- **GitHub Activity:** Public GitHub profile contributions calendar (`https://github.com/users/<username>/contributions`).
- **Tasks Clipboard:** Pressing `Ctrl+C` while text is highlighted in the Tasks viewer performs write-only clipboard copy (`St.Clipboard.set_text`); clipboard contents are never read.

---

## Credits

- **[TheRealSourcer](https://github.com/TheRealSourcer)** — Creator of the original **[Widgets](https://github.com/TheRealSourcer/widgets)** GNOME Shell extension, which **gWidgets** is forked from and builds upon.
- **[r3nhick](https://github.com/r3nhick)** — Author of **[desktop-widgets](https://github.com/r3nhick/desktop-widgets)**, from which the Digital Clock, Media Player, Tasks, GitHub Activity, App Launcher, and Screen Time widgets were adapted.

---

## License

This project is licensed under the [GNU General Public License v3.0](LICENSE).
