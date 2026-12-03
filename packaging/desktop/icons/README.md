# Desktop app icons

These files come from the [Pi Pocket Electron app at `c4536a8` (0.2.51)](https://github.com/vitalNohj/pi-pocket-desktop/tree/c4536a841c95aa284a8e09adca2f8f340d102433). Its `package.json` selects `assets/icon-512.png` for Windows and `assets/icon-mac.png` for macOS. The Mac source leaves more space around the tile and uses a 1024 px canvas for Retina. Do not use the web icon, the notification-area icon, or one platform's PNG in place of the other's.

The Electron app adapted the original Pi Pocket artwork, copyright (c) 2026 Tanner Middleton (MIT). This directory includes the Electron project's [MIT license](LICENSE) for the adapted artwork.

## Update both files

Use the `icons@1.2.3` [tool bundle](https://github.com/electron-userland/electron-builder-binaries/releases/tag/icons%401.2.3) pinned by `app-builder-lib` 26.18.1. The SHA-256 of `icons-bundle.tar.gz` is `4e5bb546c9d3ab0c2bbacc22857467bf415f742a34c2be9dd138779d2fc066f9`. With the bundle unpacked and both PNGs copied unchanged from the Electron checkout to `assets/` in a temporary directory, run there:

```sh
node icons-bundle/icon-tool.js --input=assets/icon-512.png --format=ico --out=out
node icons-bundle/icon-tool.js --input=assets/icon-mac.png --format=icns --out=out
```

Copy `out/icon.ico` and `out/icon.icns` here as `pi-pocket.ico` and `pi-pocket.icns`. Update the source revision above and the hashes in [`app-icons.test.mjs`](../../../test/desktop/app-icons.test.mjs). Do not edit the converted files. The installers use them without downloading a tool or resizing them at build time.

On Windows the same ICO goes in Setup, in the executable and beside it for the windows and the console shortcut. The desktop Start shortcut takes its icon from the executable. Windows keeps the old status artwork in [`tray.ico`](../../windows/tray.ico) for the notification area only. On macOS both app bundles in the full package name the ICNS in `CFBundleIconFile`; the desktop-only package still replaces only the desktop bundle. The menu bar glyph does not use the ICNS.
