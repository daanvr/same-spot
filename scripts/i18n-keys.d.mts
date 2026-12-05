/** Message keys the source code uses: literal keys, and prefixes of keys built at run time. */
export function usedKeys(root: string): { keys: Set<string>; prefixes: Set<string> };
