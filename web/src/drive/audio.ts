let navigationVoice: SpeechSynthesisUtterance | null = null;
export const speechSupported = () => typeof speechSynthesis !== 'undefined';

export function speakNavigation(utterance: SpeechSynthesisUtterance): void {
  navigationVoice = utterance;
  speechSynthesis.cancel();
  utterance.onend = utterance.onerror = () => { if (navigationVoice === utterance) navigationVoice = null; };
  speechSynthesis.speak(utterance);
}

export function cancelNavigation(): void {
  if (!navigationVoice || !speechSupported()) return;
  navigationVoice = null;
  speechSynthesis.cancel();
}
