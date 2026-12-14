# Gemini Chat Cleaner

A lightweight, 100% local Chrome extension (Manifest V3) for selectively filtering, flagging, and bulk-deleting conversations from [gemini.google.com](https://gemini.google.com) without deleting them one by one.

> **Privacy first:** Zero external servers, zero analytics, zero login handling. The extension runs strictly inside your already-signed-in `gemini.google.com` tab using plain, auditable JavaScript.

## Features
- **Slide-over checklist + synced sidebar checkboxes:** Flag chats either in the pop-out panel or directly in Gemini's left sidebar.
- **Instant search & quick filters:** Search by title, review only **Flagged** chats before deleting, or filter to **Duplicates** to clean up repeated chat titles.
- **Shift+Click range selection:** Click one chat, hold `Shift`, and click another to select a whole range at once.
- **Load older chats:** Automatically scrolls the Gemini sidebar to pull older conversation history into the list.
- **Safe sequential deletion:** Requires confirmation before starting, shows live progress, lets you click **Stop** at any moment, and automatically excludes Notebooks.
- **Syncs across devices:** Because it uses Gemini's native delete action, removed chats also disappear from the Gemini mobile app and other signed-in devices.

## Installation (Chrome / Edge / Brave)
1. Download this repository as a ZIP (and extract it) **or** clone it:
   ```bash
   git clone https://github.com/bored-at-scale/gemini-chat-cleaner.git
   ```
2. Open Chrome and go to `chrome://extensions`.
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** and select the extracted/cloned `gemini-chat-cleaner` folder.
5. Open (or refresh) [https://gemini.google.com](https://gemini.google.com).

## Usage
1. Expand the left sidebar in Gemini.
2. Click the **Clean Chats** pill in the bottom-right corner (or click the extension icon in Chrome's toolbar).
3. Click **Load older chats** if you want to scan further back in your history.
4. Search, filter, and check the chats you want to delete (`Shift+Click` for ranges, `⌖` to highlight a chat in the sidebar).
5. Click **Delete Selected** and confirm.

## Troubleshooting
Because this extension automates the web UI rather than using a private API, future Google layout updates to `gemini.google.com` could occasionally change a selector. If that happens, click **Copy DOM Debug Info** at the bottom of the panel (it copies only anonymized tag/attribute metadata—no chat titles or content) and open an issue with the snippet.

## License
[MIT](LICENSE)
