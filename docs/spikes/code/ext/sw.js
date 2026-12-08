let port;
globalThis.spike = (msg) => new Promise((resolve) => {
  try {
    if (!port) {
      port = chrome.runtime.connectNative("dev.fastmark.spike");
      port.onDisconnect.addListener(() => { globalThis.lastDisconnect = chrome.runtime.lastError?.message || "disconnected"; port = undefined; });
    }
    port.onMessage.addListener(function h(m) { port.onMessage.removeListener(h); resolve({ ok: true, m }); });
    port.postMessage(msg);
    setTimeout(() => resolve({ ok: false, err: globalThis.lastDisconnect }), 3000);
  } catch (e) { resolve({ ok: false, err: String(e) }); }
});
globalThis.closePort = () => { port?.disconnect(); port = undefined; };

// Viewport spike helpers.
globalThis.setWindowWidth = async (width) => {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const win = await chrome.windows.get(tab.windowId);
  await chrome.windows.update(win.id, { state: "normal", width });
  await new Promise((r) => setTimeout(r, 400));
  const after = await chrome.windows.get(win.id);
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => ({ iw: innerWidth, ow: outerWidth }) });
  return { requested: width, windowWidth: after.width, ...result };
};
globalThis.emulate = async (width, height, dpr, mobile) => {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const target = { tabId: tab.id };
  try { await chrome.debugger.attach(target, "1.3"); } catch (e) { if (!String(e).includes("Already")) return { err: String(e) }; }
  await chrome.debugger.sendCommand(target, "Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: dpr, mobile });
  if (mobile) await chrome.debugger.sendCommand(target, "Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  const [{ result }] = await chrome.scripting.executeScript({ target, func: () => ({ iw: innerWidth, ih: innerHeight, dpr: devicePixelRatio, touch: navigator.maxTouchPoints }) });
  await chrome.debugger.sendCommand(target, "Emulation.clearDeviceMetricsOverride");
  if (mobile) await chrome.debugger.sendCommand(target, "Emulation.setTouchEmulationEnabled", { enabled: false });
  await chrome.debugger.detach(target);
  const [{ result: after }] = await chrome.scripting.executeScript({ target, func: () => ({ iw: innerWidth, dpr: devicePixelRatio }) });
  return { emulated: result, afterDetach: after };
};
