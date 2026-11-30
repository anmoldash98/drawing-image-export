# Automated Drawing Exporter

Automated Drawing Exporter is an independent desktop companion for the [tldraw community plugin](https://community.obsidian.md/plugins/tldraw). It uses the renderer in the installed plugin to save SVG and PNG images beside your editable drawings, with transparent, light, or dark backgrounds.

## Install and use

1. In Obsidian Desktop, open **Settings → Community plugins → Browse**. Install and enable [tldraw](https://community.obsidian.md/plugins/tldraw) and [Automated Drawing Exporter](https://community.obsidian.md/plugins/drawing-image-export).
2. Open **Settings → Automated Drawing Exporter**, turn on **Auto-export SVG**, **Auto-export PNG**, or both, and choose an **Export background**.
3. Edit a drawing in its own tab. The exporter can finish after you switch tabs as long as the drawing stays open. For a source named `Drawing.md`, embed the exported image with `![[Drawing.md.svg]]` or `![[Drawing.md.png]]`.

Each export uses the visible page. **Transparent** is the default; **Light** and **Dark** include a solid background in exported images. Clearing a page writes a 1 × 1 image in the selected background. The companion protects existing files using checksums recorded on the device that generated them. A manually edited, preexisting, or synced image may be skipped. When a source is renamed, further saves use its new name and prior images stay at their previous paths.

## Compatibility

Tested with Obsidian Desktop 1.15.1 and tldraw 1.35.1 on macOS. The companion uses the tldraw plugin's internal live editor interface and may need an update when tldraw changes it. Keep the drawing in its own tab until the export finishes.

The companion reads and writes files in the vault and stores export checksums in Obsidian's local storage. It makes no network requests of its own. Install and enable tldraw separately.

## Build

Run `npm ci` and `npm run build` to generate `main.js`.

## Feedback

[Report a bug or request a feature](https://github.com/anmoldash98/drawing-image-export/issues/new/choose) on GitHub.
