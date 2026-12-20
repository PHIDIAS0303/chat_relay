/// <reference types="node" />
export type Pixels = {width: number; height: number; data: Buffer};
export type IconName = {type: string; name: string};
export type InventoryIcon = IconName & {category: string; digest: string};
export type LegacyRow = IconName & {x?: number; y?: number; crop?: () => Pixels};
export const maxPixels: number;
export function validSheetHeader(bytes: Buffer): boolean;
export function cropIcon(sheet: Pixels, x: number, y: number, size: number): Pixels;
export function pixelDigestV1(image: Pixels): string;
export function isIconName(value: unknown): value is IconName;
export function uniqueIcons<T extends IconName>(rows: Iterable<T>): IterableIterator<T>;
export function legacyIcons(metadata: unknown, sheet: Pixels, category: string): IterableIterator<LegacyRow>;
