export type CopyValues = Record<string, string | number>;
export type Copy = (message: string, values?: CopyValues) => string;

/** Stable keys keep punctuation and prose out of next-intl's dot-separated paths. */
export function copyKey(message: string): string {
  let hash = 2166136261;
  for (let index = 0; index < message.length; index++) {
    hash = Math.imul(hash ^ message.charCodeAt(index), 16777619);
  }
  return `m${(hash >>> 0).toString(16)}`;
}

/** Unknown strings can be user-authored poses/captions and must remain verbatim. */
export function createCopy(messages: { copy?: unknown }): Copy {
  const catalog = (messages.copy ?? {}) as Record<string, string>;
  return (message, values = {}) => {
    const translated = catalog[copyKey(message)] ?? message;
    return translated.replace(/\{(\w+)\}/g, (placeholder, key: string) =>
      Object.hasOwn(values, key) ? String(values[key]) : placeholder
    );
  };
}
