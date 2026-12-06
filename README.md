# gWidgets (V0.3.0)

<img src="./icon.svg" width="128" height="128" alt="gWidgets icon" align="right" onerror="this.style.display='none'"/>

A customizable GNOME Shell extension that brings sleek desktop widgets to your Linux desktop, with support for GNOME Shell 45–51.

<img src="./preview.png" alt="gWidgets preview" align="center" onerror="this.style.display='none'"/>

gWidgets focuses on:

- **Adaptive Aesthetic:** Follows your GNOME system theme cleanly, or adopts an Apple-style glassmorphic look when paired with translucent blur and Liquid Glass pipelines.
- **Native Integration:** Seamlessly blends into the GNOME top panel, Overview, workspace animations, and GNOME system apps.
- **Freedom:** Free and open-source software licensed under the GNU General Public License v3.0.

---

## Available Widgets

- **Analog Clock:** A real-time analog clock face with crisp vector hands and scalable hour/minute markings.
- **Digital Clock:** A scalable time display supporting 12-hour/24-hour formats, optional seconds, and AM/PM indicators.
- **Calendar:** A compact monthly calendar highlighting today's date with muted weekend styling.
- **Events:** Displays upcoming schedule items synced directly from GNOME Calendar and Evolution Data Server.
- **Weather:** Shows live temperature, conditions, feels-like status, and multi-day forecasts powered by GNOME Weather or Open-Meteo.
- **Photos:** Showcases personal images or rotating slideshows configured independently per placed photo frame.
- **Battery:** Monitors battery charge levels for your computer alongside up to four connected Bluetooth devices.
- **Media Player:** Controls local players or phone media (via KDE Connect / GSConnect) with album artwork backgrounds, interactive seeking, and word-by-word synced lyrics via LRCLIB.
- **Tasks:** Provides a persistent interactive desktop checklist with inline task creation and completion toggles.
- **GitHub Activity:** Renders the contribution heatmap graph and commit statistics for any public GitHub profile.
- **App Launcher:** Creates a clean desktop grid for quick one-click launching of installed applications.
- **Screen Time:** Tracks local focused-application usage with hourly breakdowns and multi-day history.
- **Stocks:** Displays live market quotes, percentage changes, and recent trend sparklines for configured symbols.

---

## Ratios, Sizing, and Per-Widget Customization

- **Multiple Aspect Ratios:** Every widget can be placed or switched across **`1:1`**, **`4:3`**, **`3:4`**, and **`20:9`** aspect ratios directly from the widget gallery or edit controls.
- **Flexible Zoom Scaling:** Resize any placed widget smoothly from **`40%`** to **`100%`** scale in Edit Mode while grid snapping, spacing gaps, and screen edge margins prevent overlaps automatically.
- **Individual Font Controls:** Customize **title**, **subtitle**, and **body** font sizes independently on each placed widget so every card fits your layout density cleanly.
- **Surface & Blur Controls:** Choose between **System**, **Light**, or **Dark** themes, enable translucent desktop blur or **Blur my Shell** sync, customize corner roundness (`12px`–`40px`), and toggle the **Widget stroke** border on or off for clean glassmorphism.
- **Gallery & Overview:** Open the searchable, categorized widget gallery anytime with **Super+W** or the top-panel launcher, drag previews onto your desktop or workspace previews, and manage everything through Preferences.

---

## Getting the Preview Look

To achieve a cohesive Apple/macOS-inspired glassmorphic GNOME setup like the preview screenshot above, consider pairing **gWidgets** with these extensions:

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

Or run the included local dev installer after cloning:

```bash
./local/install.sh
```

Log out and back in (on Wayland) if enabling for the first time, then enable **gWidgets** via GNOME **Extensions** (`gnome-extensions enable gwidgets@serious-capybara.com`).

---

## Issues & Contact

Bug reports, feature requests, and questions can be opened on the [GitHub issue tracker](https://github.com/serious-capybara/gwidgets/issues).

---

## Credits

- **[TheRealSourcer](https://github.com/TheRealSourcer)** — Creator of the original **[Widgets](https://github.com/TheRealSourcer/widgets)** GNOME Shell extension, which **gWidgets** is forked from and builds upon.
- **[r3nhick](https://github.com/r3nhick)** — Author of **[desktop-widgets](https://github.com/r3nhick/desktop-widgets)**, from which the Digital Clock, Media Player, Tasks, GitHub Activity, App Launcher, and Screen Time widgets were adapted.

---

## License

This project is licensed under the [GNU General Public License v3.0](LICENSE).
