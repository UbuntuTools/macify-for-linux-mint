# Roadmap: Macify and Dictado on Linux Mint

Every feature of Macify and Dictado, and how it is built natively on Cinnamon. Each row is a user story; the [epic](https://github.com/UbuntuTools/macify-for-linux-mint/issues/26) tracks them all.

## Architecture

Cinnamon is a fork of GNOME Shell: its applets and extensions are JavaScript on the same toolkit (St, Clutter, Cvc), so Macify's shell code is ported rather than rewritten.

| Layer | What | Language |
| --- | --- | --- |
| `src/macify_mint/` | Setup app, themes, icons, fonts, wallpapers, doctor, updates (from Macify) and the Cinnamon settings backend | Python, GTK4 + libadwaita |
| `cinnamon/applets/` | Menu bar, status menus, Control Center, Live Activities island, dock tweaks | JavaScript (CJS, St) |
| `cinnamon/extensions/` | OSD, window guard, magic lamp and blur effects, screenshot preview | JavaScript (CJS, Clutter) |
| Dictado | The Dictado service as is; its indicator lives in the island applet | Python + JavaScript |

## Features

| Area | Feature | How on Cinnamon | Story |
| --- | --- | --- | --- |
| Setup | Setup assistant app | GTK4 + libadwaita app (Macify's wizard), with Cinnamon-specific steps. | #1 |
| Setup | Macify fonts | Install fonts; set org.cinnamon.desktop.interface and Cinnamon's own font keys. | #2 |
| Setup | macOS windows and buttons | WhiteSur GTK theme + its Cinnamon shell theme + Muffin button layout. | #3 |
| Setup | macOS icons, cursor and generated icons | Macify's icon engine (icons.py) as is; set icon/cursor theme keys. | #4 |
| Setup | Wallpapers and accent colors | Set org.cinnamon.desktop.background; switch light/dark pair with the appearance. | #5 |
| Setup | Apps follow the look | Macify's apps.py and snaps.py as is. | #6 |
| Setup | Boot and login screens | Macify's Plymouth theme; slick-greeter (LightDM) background, theme and logo. | #7 |
| Setup | Doctor, updates, restore and uninstall | Macify's doctor/updates/uninstall with Cinnamon checks (settings, applets, extension). | #8 |
| Setup | Automatic upkeep | Macify's systemd user path unit, as is. | #9 |
| Desktop | Menu bar with the app menus | Cinnamon applet (JavaScript, St) porting appMenus.js; app menus via appmenu (dbusmenu) and GTK actions. | #10 |
| Desktop | Status menus: Wi-Fi, Bluetooth, battery, sound | Cinnamon applets porting wifiMenu, bluetoothMenu, batteryMenu, soundMenu (NetworkManager, BlueZ, UPower, PipeWire). | #11 |
| Desktop | Control Center | Cinnamon applet popup porting controlCenter.js. | #12 |
| Desktop | Live Activities island | Cinnamon applet in the panel center porting liveActivities.js. | #13 |
| Desktop | Now Playing and per-app volume | Port nowPlaying.js, mediaPlayers.js, streamVolumes.js to Cinnamon (Cvc mixer is shared). | #14 |
| Desktop | macOS volume and brightness indicator (OSD) | Cinnamon extension replacing the OSD (port osd.js). | #15 |
| Desktop | Animated dock | Cinnamon applet/panel configured as dock, porting dock.js fixes; or Plank Reloaded tuned. | #16 |
| Desktop | Dock window previews | Port dockPreview.js to Cinnamon (window thumbnails via Clutter clones). | #17 |
| Desktop | Magic lamp minimize and blur | Cinnamon effects: port the magic lamp effect and blur as a Cinnamon extension (Clutter effects). | #18 |
| Desktop | Screenshot preview and crop editor | Port screenshotPreview.js and cropEditor.js to Cinnamon. | #19 |
| Desktop | Clipboard history | Port clipboardHistory.js to Cinnamon. | #20 |
| Desktop | Display switcher | Port displaySwitcher.js to Cinnamon (Muffin monitor config). | #21 |
| Desktop | macOS shortcuts and window guard | Port keys.js and windowGuard.js to Cinnamon. | #22 |
| Dictado | Dictado works the same | Dictado's service as is; Cinnamon applet for the indicator and shortcuts; typing into windows on X11. | #23 |
| Dictado | Dictado in the island | Port dictadoStatus.js to the Cinnamon island applet. | #24 |
| Release | Package, website and releases | Debian package, GitHub Pages site and tag-driven releases like Macify. | #25 |

## Order

1. Setup: the app, themes, icons, fonts, wallpapers, doctor (Python shared with Macify).
2. The bar: menu bar with app menus, status menus, Control Center.
3. The island: Live Activities, Now Playing, per-app volume, Dictado.
4. Dock, OSD, screenshots, clipboard, display switcher, effects.
5. Boot and login screens, package, website, releases.
