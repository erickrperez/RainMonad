// Server-side only — the ElevenLabs key must never reach the client. A
// public /api/speak endpoint proxies text -> audio so the browser never
// sees the key, the same reason Rain/Anthropic/Privy calls all happen here
// instead of client-side.
import type { Env } from "./env.ts";

// ElevenLabs' "Sarah" — a premade voice actually usable via the API on a
// free-tier account. Free accounts can only call premade voices already
// attached to the account (GET /v1/voices), not the full shared voice
// library — a paid-plan-only endpoint returns 402 payment_required for
// anything else, found live when the originally-hardcoded "Rachel" (a
// library-only voice, not in the account's own premade set) failed. Swap
// the ID to any voice_id from GET /v1/voices for this account.
const VOICE_ID = "EXAVITQu4vr4xnSDxMaL"; // Sarah — Mature, Reassuring, Confident
// Low-latency model — appropriate for the short conversational lines this
// app speaks (a proposal, a question, a plan summary), not long-form narration.
const MODEL_ID = "eleven_turbo_v2_5";

/** Synthesizes speech via ElevenLabs. Returns null (never throws) when the
 * key isn't configured or the upstream call fails for any reason — this is
 * a voice-quality enhancement, not a required capability, so the caller
 * falls back to the browser's own speechSynthesis rather than surface a
 * hard error for it. */
export async function synthesizeSpeech(env: Env, text: string): Promise<ArrayBuffer | null> {
  const apiKey = env.ELEVENLABS_API_KEY;
  const trimmed = text.trim();
  if (!apiKey || !trimmed) return null;

  try {
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}?output_format=mp3_44100_128`, {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text: trimmed,
        model_id: MODEL_ID,
        voice_settings: { stability: 0.5, similarity_boost: 0.75 },
      }),
    });
    if (!res.ok) return null;
    return await res.arrayBuffer();
  } catch {
    return null;
  }
}
