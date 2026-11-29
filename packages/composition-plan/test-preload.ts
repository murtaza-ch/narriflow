// The cue model repairs a cue list out of time order with a warning (`repairCueOrder`); no step may
// ever need it, so a repair fails the test that caused it.
const warn = console.warn;
console.warn = (...args: unknown[]) => {
  if (String(args[0]).includes("caption_cue_order_repaired")) throw new Error(`caption cues out of order: ${String(args[0])}`);
  warn(...args);
};
