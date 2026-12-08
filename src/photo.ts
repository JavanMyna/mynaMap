import { maxPhotoBytes } from './model.ts'

// Canvas encoders may add ICC profiles. Remove ancillary segments before upload.
export function stripJpegMetadata(bytes: Uint8Array<ArrayBuffer>): Blob {
  const chunks: Uint8Array<ArrayBuffer>[] = [bytes.subarray(0, 2)]
  let offset = 2
  while (offset + 4 <= bytes.length && bytes[offset] === 0xff) {
    const marker = bytes[offset + 1]
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3]
    const next = offset + 2 + length
    if (length < 2 || next > bytes.length) break
    if (marker === 0xda) {
      chunks.push(bytes.subarray(offset))
      return new Blob(chunks, { type: 'image/jpeg' })
    }
    if ((marker < 0xe1 || marker > 0xef) && marker !== 0xfe) {
      chunks.push(bytes.subarray(offset, next))
    }
    offset = next
  }
  throw new Error('Could not read the encoded JPEG.')
}

export async function preparePhoto(file: File): Promise<string> {
  if (!file.type.startsWith('image/') || file.size > 25_000_000) {
    throw new Error('Choose an image under 25 MB.')
  }
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Photo processing is unavailable.')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.82, 0.65, 0.45, 0.28]) {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))
      if (blob?.type !== 'image/jpeg') continue
      const cleaned = stripJpegMetadata(new Uint8Array(await blob.arrayBuffer()))
      if (cleaned.size <= maxPhotoBytes) {
        return await new Promise((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result).split(',')[1])
          reader.onerror = () => reject(reader.error)
          reader.readAsDataURL(cleaned)
        })
      }
    }
    throw new Error('This photo could not be compressed enough. Choose a smaller image.')
  } finally {
    bitmap.close()
  }
}
