// Draws the menu-bar template icon (a mortarboard) as black-on-transparent PNGs:
// yolo-univ-menubarTemplate.png (18 pt) and @2x. macOS tints template images
// for light and dark menu bars. Run: node assets/branding/make-menubar-icon.mjs
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// Shape in an 18x18 unit square.
const inside = (x, y) =>
  Math.abs(x - 9) / 8.2 + Math.abs(y - 6.2) / 3.6 <= 1 || // board
  (y >= 7.6 && y <= 11.8 && Math.abs(x - 9) <= 4.6 - (y - 7.6) * 0.15) || // cap
  (x >= 15.2 && x <= 16.2 && y >= 6.2 && y <= 12.2) || // tassel cord
  Math.hypot(x - 15.7, y - 13.2) <= 1.3; // tassel end

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
function png(size) {
  const ss = 4, rows = [];
  for (let py = 0; py < size; py++) {
    const row = Buffer.alloc(1 + size * 4);
    for (let px = 0; px < size; px++) {
      let hit = 0;
      for (let i = 0; i < ss; i++) for (let j = 0; j < ss; j++) if (inside(((px + (i + 0.5) / ss) * 18) / size, ((py + (j + 0.5) / ss) * 18) / size)) hit++;
      row[1 + px * 4 + 3] = Math.round((255 * hit) / (ss * ss));
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}
writeFileSync(join(here, "yolo-univ-menubarTemplate.png"), png(18));
writeFileSync(join(here, "yolo-univ-menubarTemplate@2x.png"), png(36));
