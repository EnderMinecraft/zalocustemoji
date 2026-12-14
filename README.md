# Zalo Custom Reactions (MV3)

A lightweight, self-contained **Manifest V3** browser extension for **Zalo Web (`chat.zalo.me`)** that unlocks full Unicode emoji reactions, custom text/emoji reactions, favorites pinning, and live reaction API inspection—with zero telemetry or bloat.

## Features

- **Full Unicode Emoji Catalog:** Generates emojis across standard Unicode Emoji blocks (`Smileys`, `Symbols`, `Travel`, `Extra`, plus curated ZWJ sequences like `❤️‍🔥`, `🫡`, `🫠`, `🥹`, `👨‍💻`, `🏳️‍🌈`) with category tabs and instant search filtering.
- **Custom Text & Emoji Reactions:** Configure custom `rIcon` strings (emojis or short text) and explicit numeric `rType` IDs from the extension popup, or send any pasted emoji/text on the fly via the **Quick-send (`Enter`)** input.
- **Deterministic `rType` Mapping:** Automatically hashes unconfigured Unicode emojis into deterministic `rType` IDs (`200–999`) so reactions remain consistent across sessions.
- **Favorites & Recents:** Right-click any emoji in the in-page `+` popover to pin/unpin it to **Favorites**, alongside a **Recently Used** row persisted in `localStorage`.
- **Sender-Side Badge Rendering:** Patches React Fiber `iconMap` references and overrides Zalo's `.emoji-sizer` sprite CSS so custom reactions render visibly in the sender's message pill instead of a blank space.
- **Override Mode & API Verification Log:** Optionally swap a target `rType` (e.g., `3` / `/-strong`) on outgoing reactions and inspect live HTTP status and `error_code` responses from `/api/message/reaction` and `/api/group/reaction` directly in the popup.

## How It Works

Zalo Web validates reaction icons client-side via `iconMap[rType]` and encrypts outgoing `react_list` payloads (`JSON.stringify` → `encodeAES`) before sending them to `/api/message/reaction` or `/api/group/reaction`.

This extension splits responsibilities across two MV3 execution worlds:

1. **`content-bridge.js` (`ISOLATED` world, `document_start`):** Syncs user configuration and captured API logs between `chrome.storage.local` and the page context via `window.postMessage`.
2. **`inject-main.js` (`MAIN` world, `document_start`):**
   - Wraps `JSON.stringify` to intercept inner `{ rMsg, rIcon, rType, source }` reaction payloads before encryption—avoiding fragile Webpack chunk/module IDs.
   - Observes `#app` for `.reaction-emoji-list`, extracts `memoizedProps.sendReaction` from React Fiber (`__reactInternalInstance` / `__reactFiber$`), and injects the `.zcr-picker` `+` popover.
   - Registers custom `rType → rIcon` entries in discovered `iconMap` objects and renders `.zcr-custom-badge` spans inside message reaction pills.
   - Wraps `fetch` and `XMLHttpRequest` to capture `/api/message/reaction` and `/api/group/reaction` responses for verification.

## Project Structure

```text
custom-reaction-fork/
├── manifest.json        # MV3 manifest (storage + chat.zalo.me permissions)
├── content-bridge.js    # ISOLATED-world storage & messaging bridge
├── inject-main.js       # MAIN-world hooks, Unicode catalog, picker & badge renderer
├── content-styles.css   # In-page popover & sprite-override badge styles
├── popup.html           # Extension popup UI
├── popup.css            # Popup styling
├── popup.js             # Custom reaction config & live API log viewer
└── README.md            # Project documentation
```

## Installation (Chrome / Edge)

1. Open `chrome://extensions` (Chrome) or `edge://extensions` (Edge).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `custom-reaction-fork` folder.
4. Open or reload `https://chat.zalo.me`.

## Usage

- **Send a Unicode or Custom Reaction:** Hover over any message, click the `+` button next to Zalo's reaction bar, and pick an emoji, filter by category/keyword, or type in the **Quick-send** box and press `Enter`.
- **Pin Favorites:** Right-click any emoji in the popover to pin or unpin it.
- **Manage Presets & Check `error_code`:** Click the extension icon in your browser toolbar to add/remove custom `rType`/`rIcon` pairs, toggle **Override Mode**, or view the **API Verification Log**.

## Disclaimer

This project is intended for educational and client-side customization purposes on Zalo Web and is not affiliated with or endorsed by Zalo or VNG Corporation.

Big thanks to ncdai for his Zadark extension, which is used to build this silly project
