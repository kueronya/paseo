import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";

interface PaseoTVVoiceModule {
  recognize(): Promise<string | null>;
}

export class TVVoiceInputUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TVVoiceInputUnavailableError";
  }
}

export async function recognizeTVVoiceInput(): Promise<string | null> {
  if (Platform.OS !== "android") {
    throw new TVVoiceInputUnavailableError("TV voice input requires Android.");
  }
  const voiceModule = requireOptionalNativeModule<PaseoTVVoiceModule>("PaseoTVVoice");
  if (voiceModule === null) {
    throw new TVVoiceInputUnavailableError("Rebuild the TV app to enable voice input.");
  }
  return voiceModule.recognize();
}
