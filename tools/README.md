# Asset build scripts (not needed to run the site)

- `make_blobs.py` — extracts the four globules from `assets/reigonalpha6.jpg`, completes the
  silhouettes cropped by the frame, adds the globule in `tools/blob_extra.png`, takes the top-right one from `tools/blob_tr.png`, and writes the baked signed-distance atlas
  (`assets/hero3d/sdf_atlas.webp`, lossless), colour textures and `blobs.json` used by `js/blobs.js`.
  Needs numpy, scipy, opencv-python, pillow.
- `make_font.py OUT.json [FONT.otf]` — builds the letter shapes for the 3D name
  (`assets/hero3d/hero_compact_text.json`) from an installed SF Compact Text Heavy Italic.
  Needs fonttools, uharfbuzz, opencv-python, numpy.

# Serving this checkout on the LAN

- `serve.py` — the site on port 6280 (not 8000 or 5000, which other dev servers grab), every interface, `Cache-Control: no-store`, and `/fps-log`
  (the globe's `?fpslog`) printed to the log. The MDR kiosk iMac shows `/new-modality/` from here
  (`http://DISCO-MAX.local:6280/new-modality/?lite&fpslog`) whenever it answers; otherwise banj.io (mdr.lambda.group repo: `iMac/kiosk-launch.sh`).
- `io.banj.site.plist` — keeps `serve.py` running (and starts it at login):
  `cp tools/io.banj.site.plist ~/Library/LaunchAgents/ && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/io.banj.site.plist`.
  macOS has to allow Python to read `~/Documents` first (System Settings → Privacy & Security →
  Files and Folders, or Full Disk Access for `/opt/homebrew/bin/python3`); until then it hangs before
  listening. Log: `~/Library/Logs/banj-site.log`.
