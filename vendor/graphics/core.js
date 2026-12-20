import {createHash} from "node:crypto";
import {PNG} from "pngjs";

export const maxPixels = 16_777_216;

// Bound allocation before handing bytes to either the sync or async pngjs decoder.
export function validSheetHeader(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 24 || bytes.length > 80 * 1024 ** 2
    || bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR") return false;
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  return width > 0 && height > 0 && width * height <= maxPixels;
}

// Chat Relay's existing visual identity. File integrity hashes still use the exact bytes.
export function pixelDigestV1(image) {
  let data = image.data;
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3] && (data[i] || data[i + 1] || data[i + 2])) {
      if (data === image.data) data = Buffer.from(data);
      data.fill(0, i, i + 3);
    }
  }
  return createHash("sha256").update(`rgba:${image.width}x${image.height}:`).update(data).digest("hex");
}

export function isIconName(value) {
  return typeof value?.name === "string" && value.name.length > 0 && value.name.length <= 200
    && typeof value.type === "string" && value.type.length > 0;
}

// Call once per category. Repeated names stay ambiguous even when the art is identical.
export function* uniqueIcons(rows) {
  const byName = new Map();
  for (const row of rows) {
    if (!isIconName(row)) continue;
    byName.set(row.name, byName.has(row.name) ? undefined : row);
  }
  for (const row of byName.values()) if (row) yield row;
}

function validCrop(sheet, x, y, size) {
  return Number.isSafeInteger(size) && size > 0 && size <= 128
    && Number.isSafeInteger(x) && Number.isSafeInteger(y) && x >= 0 && y >= 0
    && Number.isSafeInteger(sheet?.width) && Number.isSafeInteger(sheet.height)
    && sheet.width > 0 && sheet.height > 0 && sheet.width * sheet.height <= maxPixels
    && x + size <= sheet.width && y + size <= sheet.height
    && Buffer.isBuffer(sheet.data) && sheet.data.length === sheet.width * sheet.height * 4;
}

export function cropIcon(sheet, x, y, size) {
  if (!validCrop(sheet, x, y, size)) throw new RangeError("Invalid icon crop");
  const image = {width: size, height: size, data: Buffer.alloc(size * size * 4)};
  PNG.bitblt(sheet, image, x, y, size, size, 0, 0);
  return image;
}

// Keep named entries without usable artwork so the consumer can still show a label.
export function* legacyIcons(metadata, sheet, category) {
  const group = category === "space-location" && metadata?.[category] == null ? "planet" : category;
  const rows = metadata?.[group];
  if (!Array.isArray(rows)) return;
  for (const row of rows) {
    const {name, type = group} = row ?? {};
    if (!isIconName({type, name})) continue;
    const {x, y, size} = row.icon ?? {};
    if (size !== 32 || !validCrop(sheet, x, y, size)) {
      yield {type, name};
      continue;
    }
    yield {type, name, x, y, crop: () => cropIcon(sheet, x, y, size)};
  }
}
