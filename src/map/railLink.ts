// Per-browser preference. Changing it never changes the map settings of other users.
const key = "mgis:railway-direct";
const listeners = new Set<() => void>();
let enabled = true;
try { enabled = localStorage.getItem(key) !== "off"; } catch { /* No storage. */ }

export const allowDirect = () => enabled;
export function watchDirect(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function update(value: boolean) {
  if (enabled === value) return;
  enabled = value;
  for (const listener of listeners) listener();
}
export function setDirect(value: boolean) {
  try { localStorage.setItem(key,value ? "on" : "off"); } catch { /* Use tab memory. */ }
  update(value);
}
if (typeof window !== "undefined") window.addEventListener("storage", event => {
  if (event.key === key || event.key === null) update(event.newValue !== "off");
});
