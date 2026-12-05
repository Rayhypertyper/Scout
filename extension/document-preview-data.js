/* global atob, Blob, DecompressionStream, TextDecoder */
(() => {
  const MAX_BYTES = 5 * 1024 * 1024;
  const MAX_XML_BYTES = 4 * 1024 * 1024;
  const PDF_TYPE = "application/pdf";
  const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

  function decodeDocument(value) {
    if (!value || typeof value.name !== "string" || !value.name.trim()
      || ![PDF_TYPE, DOCX_TYPE].includes(value.type)
      || !Number.isInteger(value.size) || value.size <= 0 || value.size > MAX_BYTES
      || typeof value.base64 !== "string" || value.base64.length > Math.ceil(MAX_BYTES / 3) * 4) {
      throw new Error("Invalid saved document");
    }
    const binary = atob(value.base64);
    if (binary.length !== value.size) throw new Error("Incomplete saved document");
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    return { bytes, blob: new Blob([bytes], { type: value.type }) };
  }

  // Read only the main DOCX XML part. Never load links, images, macros, or
  // external relationships from a saved document.
  async function readDocxXml(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = bytes.length - 22;
    const lowerBound = Math.max(0, end - 65_535);
    for (; end >= lowerBound; end--) {
      if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === bytes.length) break;
    }
    if (end < lowerBound || view.getUint16(end + 4, true) !== 0 || view.getUint16(end + 6, true) !== 0) throw new Error("Invalid DOCX archive");
    const entries = view.getUint16(end + 10, true);
    let offset = view.getUint32(end + 16, true);
    const decoder = new TextDecoder();
    for (let index = 0; index < entries; index++) {
      if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) throw new Error("Invalid DOCX directory");
      const flags = view.getUint16(offset + 8, true);
      const method = view.getUint16(offset + 10, true);
      const packedSize = view.getUint32(offset + 20, true);
      const size = view.getUint32(offset + 24, true);
      const nameLength = view.getUint16(offset + 28, true);
      const next = offset + 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
      if (next > end) throw new Error("Invalid DOCX entry");
      const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
      if (name === "word/document.xml") {
        if ((flags & 1) || size > MAX_XML_BYTES || ![0, 8].includes(method)) throw new Error("Unsupported DOCX content");
        const local = view.getUint32(offset + 42, true);
        if (local + 30 > offset || view.getUint32(local, true) !== 0x04034b50) throw new Error("Invalid DOCX content");
        const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        if (start + packedSize > offset) throw new Error("Incomplete DOCX content");
        const packed = bytes.subarray(start, start + packedSize);
        if (method === 0) {
          if (packed.length !== size) throw new Error("Incomplete DOCX text");
          return decoder.decode(packed);
        }
        const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
        const chunks = [];
        let length = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.length;
            if (length > MAX_XML_BYTES || length > size) throw new Error("DOCX text exceeds preview limit");
            chunks.push(value);
          }
        } finally {
          await reader.cancel();
        }
        if (length !== size) throw new Error("Incomplete DOCX text");
        const xml = new Uint8Array(length);
        let position = 0;
        for (const chunk of chunks) { xml.set(chunk, position); position += chunk.length; }
        return decoder.decode(xml);
      }
      offset = next;
    }
    throw new Error("DOCX text is missing");
  }

  globalThis.ScoutDocumentPreview = { decodeDocument, readDocxXml, PDF_TYPE };
})();
