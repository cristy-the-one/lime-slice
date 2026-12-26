/** Decode an `LMP1` binary preview frame (`"LMP1"` + u32 LE header len + UTF-8 JSON meta + aligned f32 LE positions). */
export function decodePreviewMeshFrame(raw: ArrayBuffer): { positions: Float32Array; seatMm?: number; note?: string } {
  const bytes = new Uint8Array(raw);
  if (bytes.byteLength < 8 || bytes[0] !== 0x4c || bytes[1] !== 0x4d || bytes[2] !== 0x50 || bytes[3] !== 0x31) {
    throw new Error("Unexpected preview mesh frame.");
  }
  const view = new DataView(raw);
  const headerLen = view.getUint32(4, true);
  const pad = (4 - (headerLen % 4)) % 4;
  const posOffset = 8 + headerLen + pad;
  if (posOffset > bytes.byteLength || (bytes.byteLength - posOffset) % 4 !== 0) {
    throw new Error("Truncated preview mesh frame.");
  }
  const meta = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + headerLen))) as {
    seatMm?: number;
    note?: string | null;
  };
  const positions = new Float32Array(raw, posOffset, (bytes.byteLength - posOffset) / 4);
  return {
    positions,
    ...(typeof meta.seatMm === "number" && Number.isFinite(meta.seatMm) ? { seatMm: meta.seatMm } : {}),
    ...(typeof meta.note === "string" && meta.note ? { note: meta.note } : {}),
  };
}
