import { StreamEvent } from './types';

/**
 * AWS EventStream binary encoder.
 *
 * Encodes Kiro-format events into the AWS binary event stream protocol
 * (application/vnd.amazon.eventstream) used by Amazon Q / CodeWhisperer.
 *
 * Message format:
 *   [4 bytes: total length] [4 bytes: headers length] [4 bytes: prelude CRC]
 *   [headers] [payload JSON] [4 bytes: message CRC]
 *
 * Header format:
 *   [1 byte: name length] [name bytes] [1 byte: type (7=string)] [2 bytes: value length] [value bytes]
 */

const HEADER_TYPE_STRING = 7;

// Precomputed CRC32 table (IEEE 802.3)
const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data: Buffer, start: number = 0, end: number = data.length): number {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Encode a single string header */
function encodeHeader(name: string, value: string): Buffer {
  const nameBuf = Buffer.from(name, 'utf8');
  const valueBuf = Buffer.from(value, 'utf8');
  const buf = Buffer.alloc(1 + nameBuf.length + 1 + 2 + valueBuf.length);
  let offset = 0;

  buf.writeUInt8(nameBuf.length, offset);      offset += 1;
  nameBuf.copy(buf, offset);                    offset += nameBuf.length;
  buf.writeUInt8(HEADER_TYPE_STRING, offset);   offset += 1;
  buf.writeUInt16BE(valueBuf.length, offset);   offset += 2;
  valueBuf.copy(buf, offset);

  return buf;
}

/** Encode an event message */
export function encodeEventMessage(
  eventType: string,
  payload: Record<string, unknown>,
): Buffer {
  const headers = Buffer.concat([
    encodeHeader(':message-type', 'event'),
    encodeHeader(':event-type', eventType),
    encodeHeader(':content-type', 'application/json'),
  ]);
  const payloadBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  const headersLength = headers.length;
  const totalLength = 12 + headersLength + payloadBuf.length + 4; // 12=prelude+preludeCRC, 4=messageCRC
  const buf = Buffer.alloc(totalLength);
  let offset = 0;

  // Prelude: total length (4), headers length (4), prelude CRC (4)
  buf.writeUInt32BE(totalLength, offset);     offset += 4;
  buf.writeUInt32BE(headersLength, offset);   offset += 4;
  buf.writeUInt32BE(crc32(buf, 0, 8), offset); offset += 4;

  // Headers
  headers.copy(buf, offset);                   offset += headersLength;

  // Payload
  payloadBuf.copy(buf, offset);                offset += payloadBuf.length;

  // Message CRC (over headers + payload)
  buf.writeUInt32BE(crc32(buf, 0, offset), offset);

  return buf;
}

/** Encode an exception (error) event */
export function encodeExceptionMessage(
  exceptionType: string,
  payload: Record<string, unknown>,
): Buffer {
  const headers = Buffer.concat([
    encodeHeader(':message-type', 'exception'),
    encodeHeader(':exception-type', exceptionType),
    encodeHeader(':content-type', 'application/json'),
  ]);
  const payloadBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  const headersLength = headers.length;
  const totalLength = 12 + headersLength + payloadBuf.length + 4;
  const buf = Buffer.alloc(totalLength);
  let offset = 0;

  buf.writeUInt32BE(totalLength, offset);     offset += 4;
  buf.writeUInt32BE(headersLength, offset);   offset += 4;
  buf.writeUInt32BE(crc32(buf, 0, 8), offset); offset += 4;

  headers.copy(buf, offset);                   offset += headersLength;
  payloadBuf.copy(buf, offset);                offset += payloadBuf.length;
  buf.writeUInt32BE(crc32(buf, 0, offset), offset);

  return buf;
}

/**
 * Write a Kiro-format StreamEvent to a writable stream as an AWS event stream message.
 */
export function writeEvent(
  output: NodeJS.WritableStream,
  event: StreamEvent,
): void {
  if (event.assistantResponseEvent) {
    output.write(encodeEventMessage('assistantResponseEvent', event.assistantResponseEvent as any));
  } else if (event.messageMetadataEvent) {
    output.write(encodeEventMessage('messageMetadataEvent', event.messageMetadataEvent as any));
  } else if (event.toolUseEvent) {
    output.write(encodeEventMessage('toolUseEvent', { ...event.toolUseEvent, stop: true }));
  } else if (event.reasoningContentEvent) {
    output.write(encodeEventMessage('reasoningContentEvent', event.reasoningContentEvent as any));
  }
}
