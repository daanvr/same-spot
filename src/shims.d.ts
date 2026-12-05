declare module 'banana-i18n' {
  export type BananaParam = string | number | object | undefined;
  export default class Banana {
    constructor(locale: string, options?: { messages?: Record<string, unknown>; finalFallback?: string; wikilinks?: boolean });
    locale: string;
    load(messages: Record<string, unknown>, locale?: string): void;
    i18n(key: string, ...params: BananaParam[]): string;
    setLocale(locale: string): void;
    getMessage(key: string): string;
  }
}

declare module '*.css?inline' {
  const css: string;
  export default css;
}
