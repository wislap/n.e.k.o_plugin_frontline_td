// Stateless semantic UI audio event bus bridging UI, Meta, Save, and Keybinding
// actions to the app audio runtime without coupling callers to AudioDirector.
import type { AudioCueId } from '../audio/index';

type UiAudioCueListener = (cue: AudioCueId) => void;

const listeners = new Set<UiAudioCueListener>();

// Broadcasts a semantic UI or stage audio cue to active runtime subscribers.
export function emitUiAudioCue(cue: AudioCueId): void {
  for (const listener of [...listeners]) {
    if (listeners.has(listener)) listener(cue);
  }
}

// Subscribes a runtime listener to semantic UI audio cue broadcasts.
export function subscribeUiAudioCues(listener: UiAudioCueListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
