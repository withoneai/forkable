export function realSearchHome(): string;
export function snapshotRealHome(home?: string): Map<string, string>;
export function diffRealHome(before: Map<string, string>, after: Map<string, string>): string[];
export function watchRealHome(label?: string): () => string[];
