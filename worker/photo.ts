import { decode } from 'jpeg-js'
import { maxPhotoBytes } from '../src/model.ts'

export function jpegBytes(value: string): Uint8Array<ArrayBuffer> {
  if (value.length > 4 * Math.ceil(maxPhotoBytes / 3) || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new Error('Invalid photo encoding.')
  }
  const bytes = Uint8Array.from(atob(value), character => character.charCodeAt(0))
  if (bytes.length > maxPhotoBytes || bytes[0] !== 255 || bytes[1] !== 216) throw new Error('Invalid JPEG.')

  // Accept baseline canvas JPEGs. Reject comment, EXIF, XMP and trailing data.
  let index = 2
  let dimensions = false
  while (index < bytes.length - 3) {
    if (bytes[index++] !== 255) break
    const marker = bytes[index++]
    const length = bytes[index] * 256 + bytes[index + 1]
    if (length < 2 || index + length > bytes.length) break
    if (marker === 0xe0) {
      if (length !== 16 || bytes.slice(index + 2, index + 7).join(',') !== '74,70,73,70,0' ||
          bytes[index + 14] || bytes[index + 15]) break
    } else if (marker === 0xc0) {
      const height = bytes[index + 3] * 256 + bytes[index + 4]
      const width = bytes[index + 5] * 256 + bytes[index + 6]
      if (dimensions || length < 8 || !width || !height || width > 1600 || height > 1600) break
      dimensions = true
    } else if (marker === 0xda && dimensions) {
      for (let offset = index + length; offset < bytes.length - 1; offset++) {
        if (bytes[offset] !== 255) continue
        const next = bytes[++offset]
        if (next === 0xd9 && offset === bytes.length - 1) {
          decode(bytes, { useTArray: true, tolerantDecoding: false, maxResolutionInMP: 3, maxMemoryUsageInMB: 48 })
          return bytes
        }
        if (next !== 0 && (next < 0xd0 || next > 0xd7)) break
      }
      break
    } else if (marker !== 0xdb && marker !== 0xc4 && marker !== 0xdd) {
      break
    }
    index += length
  }
  throw new Error('Invalid or metadata-bearing JPEG.')
}
