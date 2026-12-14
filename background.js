// Clicking the Chrome toolbar icon toggles the Gemini Chat Cleaner panel
// on the active gemini.google.com tab (or opens Gemini if not on it).
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || !tab.id) return;

  const isGemini = typeof tab.url === "string" && tab.url.startsWith("https://gemini.google.com");

  if (!isGemini) {
    await chrome.tabs.create({ url: "https://gemini.google.com/app" });
    return;
  }

  try {
    await chrome.tabs.sendMessage(tab.id, { type: "GCC_TOGGLE_PANEL" });
  } catch (err) {
    // Content script may not be attached yet (e.g., tab was open before installing extension).
    await chrome.tabs.reload(tab.id);
  }
});
