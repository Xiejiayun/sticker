import type { ImageProvider } from "./types";
import { MockImageProvider } from "./mock-provider";
import { OpenAIRelayImageProvider } from "./openai-relay";

export { AIProviderError, isAIProviderError, sanitizeProviderErrorSnippet } from "./types";
export type { AIProviderErrorCode, ImageProvider } from "./types";

export function getImageProvider(): ImageProvider {
  const providerName = (process.env.AI_IMAGE_PROVIDER || "mock").toLowerCase();

  switch (providerName) {
    case "openai":
    case "openai-relay":
      return new OpenAIRelayImageProvider();
    case "mock":
    default:
      return new MockImageProvider();
  }
}
