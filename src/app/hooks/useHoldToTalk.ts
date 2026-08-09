import { useEffect } from "react";

function isEditableFocused(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || (el as HTMLElement).isContentEditable;
}

/** Holding the spacebar starts voice input, releasing it stops — the same
 * "push to talk" convention as Discord/Slack/Zoom. Only engages when no
 * editable field currently has focus, so it never fights normal typing
 * (including literal space characters) in the field it powers: click into
 * the field to type, click out of it (or just leave it unfocused) and
 * hold Space to talk instead. Ignores the key-repeat events a held key
 * generates and any modifier combo, so it never fights a browser/OS
 * shortcut either. `stop` always fires on keyup regardless of focus, so a
 * focus change mid-hold can never leave the mic stuck listening. */
export function useHoldToTalk(enabled: boolean, start: () => void, stop: () => void) {
  useEffect(() => {
    if (!enabled) return;

    function onKeyDown(e: KeyboardEvent) {
      if (e.code !== "Space" || e.repeat) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (isEditableFocused()) return;
      e.preventDefault(); // stop the page from scrolling on spacebar
      start();
    }
    function onKeyUp(e: KeyboardEvent) {
      if (e.code !== "Space") return;
      stop();
    }

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [enabled, start, stop]);
}
