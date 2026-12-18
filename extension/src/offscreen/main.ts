// Offscreen document: the only place a service worker can write the clipboard from.
chrome.runtime.onMessage.addListener((msg: { t?: string; text?: string }, _sender, respond) => {
  if (msg.t !== "offscreen-copy" || typeof msg.text !== "string") return false;
  const ta = document.getElementById("t");
  if (!(ta instanceof HTMLTextAreaElement)) return false;
  ta.value = msg.text;
  ta.select();
  const ok = document.execCommand("copy");
  respond({ ok });
  return false;
});
