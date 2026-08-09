import { useEffect, useRef } from "react";

// Any focused element with its own native keyboard behavior — not just
// text-editable fields. A <button> activates on Space by default; if
// hold-to-talk didn't exclude it too, clicking the mic button (which
// leaves it focused) and then genuinely holding Space to talk would fire
// BOTH the button's own click-via-space AND a second start() — found live
// as exactly the kind of "sometimes it just doesn't behave the same way
// twice" inconsistency this was meant to fix, not a one-off.
function isInteractiveElementFocused(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON" || tag === "A") return true;
  if ((el as HTMLElement).isContentEditable) return true;
  return false;
}

/** Holding the spacebar starts voice input, releasing it stops — the same
 * "push to talk" convention as Discord/Slack/Zoom. Only engages when no
 * focused element has its own native response to Space (a text field, a
 * button, a link, ...), so it never fights normal typing (including
 * literal space characters) or a focused button's own space-to-click
 * behavior: click into a field to type, click a button to activate it,
 * click somewhere neutral (or just don't focus anything) and hold Space
 * to talk instead. Ignores the key-repeat events a held key generates and
 * any modifier combo, so it never fights a browser/OS shortcut either.
 *
 * `start`/`stop` are read through refs, and the keydown/keyup listeners
 * are attached once (only re-subscribing if `enabled` itself changes),
 * not whenever `start`/`stop`'s identity changes. This matters: a caller
 * that passes an inline arrow (`() => start(true)`) gets a new function
 * every render, and both `useSpeechInput`'s live transcript updates
 * trigger exactly that kind of render *during* an active hold — found
 * live as the actual cause of "spacebar is inconsistent": with `start`/
 * `stop` in the effect's own dependency array, each interim transcript
 * mid-hold tore the listeners down and rebuilt them, silently resetting
 * `heldByUs` (a plain closure variable, not a ref, in that version) before
 * the matching keyup ever saw it — so `stop()` sometimes just never fired.
 *
 * A keyup only ever stops a session this hook itself started on the
 * matching keydown (`heldByUs` below) — so a focus change mid-hold still
 * can't leave the mic stuck listening (the stop always fires for a hold
 * this hook started), while a keyup that was never ours to begin with
 * (Space released while a button has focus) doesn't fight that button's
 * own native activate-on-release behavior. */
export function useHoldToTalk(enabled: boolean, start: () => void, stop: () => void) {
  const startRef = useRef(start);
  startRef.current = start;
  const stopRef = useRef(stop);
  stopRef.current = stop;
  const heldByUsRef = useRef(false);

  useEffect(() => {
    if (!enabled) return;

    function onKeyDown(e: KeyboardEvent) {
      if (e.code !== "Space" || e.repeat) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (isInteractiveElementFocused()) return;
      e.preventDefault(); // stop the page from scrolling on spacebar
      heldByUsRef.current = true;
      startRef.current();
    }
    function onKeyUp(e: KeyboardEvent) {
      if (e.code !== "Space") return;
      if (!heldByUsRef.current) return;
      heldByUsRef.current = false;
      stopRef.current();
    }

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [enabled]);
}
